'use strict';

/**
 * Bidirectional Codex & Codex Worker App-Server Connector
 * Runs one isolated `<binary> app-server --stdio` per Codex agent (strict CODEX_HOME isolation):
 *  - Native thread/start, thread/resume, turn/start, turn/steer (mid-flight steering!), turn/interrupt
 *  - Real-time streaming reasoning, tool calls, command outputs, and text deltas
 *  - True interactive remote approval & user input:
 *      * item/commandExecution/requestApproval
 *      * item/fileChange/requestApproval
 *      * item/permissions/requestApproval
 *      * item/tool/requestUserInput
 *      * legacy execCommandApproval / applyPatchApproval
 *  - Respects desktop writer locks and retries a refused resume once
 */

const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const broker = require('../interactive-broker');
const { ensureCodexProjectRoot } = require('./codex');

class CodexAppServerClient {
  constructor(agent) {
    this.agent = agent;
    this.proc = null;
    this.readyPromise = null;
    this.nextId = 1;
    this.pendingRpc = new Map();
    this.dispatching = new Set(); // rawId with a thread/resume, turn/start or turn/steer in progress
    this.resumedThreads = new Set(); // rawId
    this.activeTurns = new Map(); // rawId -> turnId
    this.itemContextById = new Map(); // `${rawId}:${itemId}` -> { changes, command, cwd, type }
    this.buf = '';
    this.lastActivityAt = 0;
    this.startedAt = 0;
  }

  ensureStarted() {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      this.lastActivityAt = Date.now();
      return this.readyPromise;
    }
    if (!this.agent.binary || !fs.existsSync(this.agent.binary)) {
      return Promise.reject(new Error(`未找到 ${this.agent.name} 可执行文件: ${this.agent.binary}`));
    }

    this.resumedThreads.clear();
    this.activeTurns.clear();
    this.itemContextById.clear();
    this.buf = '';

    const proc = spawn(this.agent.binary, ['app-server', '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HOME: os.homedir(),
        CODEX_HOME: this.agent.codexHome
      }
    });
    this.proc = proc;
    this.startedAt = Date.now();
    this.lastActivityAt = Date.now();

    proc.stdout.on('data', chunk => {
      if (this.proc !== proc) return;
      this.lastActivityAt = Date.now();
      this.buf += chunk.toString('utf8');
      const lines = this.buf.split('\n');
      this.buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          this.handleMessage(JSON.parse(line));
        } catch {}
      }
    });

    proc.stderr.on('data', chunk => {
      const s = chunk.toString('utf8').trim();
      if (s && /error|panic|fatal/i.test(s)) {
        console.error(`[Codex AppServer ${this.agent.id} stderr]`, s.slice(0, 300));
      }
    });

    proc.on('close', code => {
      if (this.proc && this.proc !== proc) return;
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
      }
      const affectedIds = new Set([...this.activeTurns.keys(), ...this.resumedThreads, ...this.dispatching]);
      for (const rawId of affectedIds) {
        const tid = `${this.agent.id}:${rawId}`;
        broker.clearInteraction(tid, 'process_exited');
        broker.endStream(tid);
      }
      this.resumedThreads.clear();
      this.activeTurns.clear();
      for (const [id, entry] of this.pendingRpc.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${this.agent.name} app-server 已退出 (code ${code})`));
        this.pendingRpc.delete(id);
      }
    });

    this.readyPromise = this.rpc('initialize', {
      clientInfo: { name: 'co-agents-hub', version: '2.0.0' },
      capabilities: { experimentalApi: true }
    }, 15000).then(res => {
      this.notify('initialized', {});
      return res;
    }).catch(err => {
      try { proc.kill(); } catch {}
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
      }
      throw err;
    });

    return this.readyPromise;
  }

  write(obj) {
    if (!this.proc?.stdin || this.proc.killed || this.proc.exitCode != null ||
        this.proc.stdin.destroyed || this.proc.stdin.writableEnded || this.proc.stdin.writable === false) {
      throw new Error(`${this.agent.name} app-server stdin 不可用`);
    }
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  rpc(method, params, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this.pendingRpc.delete(id);
            reject(new Error(`Codex RPC ${method} 超时`));
          }, timeoutMs)
        : null;
      this.pendingRpc.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  notify(method, params) {
    try {
      this.write({ jsonrpc: '2.0', method, params });
    } catch {}
  }

  handleMessage(msg) {
    if (msg.id !== undefined && !msg.method) {
      const entry = this.pendingRpc.get(msg.id);
      if (!entry) return;
      if (entry.timer) clearTimeout(entry.timer);
      this.pendingRpc.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.id !== undefined && msg.method) {
      this.handleServerRequest(msg);
      return;
    }

    if (msg.method) {
      this.handleNotification(msg.method, msg.params || {});
    }
  }

  handleNotification(method, params) {
    const rawId = params.threadId || params.thread?.id;
    if (!rawId) return;
    const threadId = `${this.agent.id}:${rawId}`;

    if (method === 'turn/started') {
      const turnId = params.turn?.id || params.turnId;
      if (turnId) this.activeTurns.set(rawId, turnId);
      broker.startStream(threadId, { label: `${this.agent.name} 正在执行…`, activeTurnId: turnId });
    } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const delta = params.delta || params.text || '';
      if (delta) {
        broker.updateStream(threadId, s => {
          s.thinking += delta;
          if (!s.tools.length) s.label = '正在思考中…';
        });
      }
    } else if (method === 'item/agentMessage/delta') {
      const delta = params.delta || params.text || '';
      if (delta) {
        broker.updateStream(threadId, s => {
          s.text += delta;
          s.label = '正在生成回复…';
        });
      }
    } else if (method === 'item/started') {
      const item = params.item || {};
      const type = item.type || '';
      if (item.id && rawId) {
        this.itemContextById.set(`${rawId}:${item.id}`, {
          type,
          changes: Array.isArray(item.changes) ? item.changes : [],
          command: item.command,
          cwd: item.cwd || ''
        });
        if (this.itemContextById.size > 400) {
          const firstKey = this.itemContextById.keys().next().value;
          if (firstKey) this.itemContextById.delete(firstKey);
        }
      }
      if (/command|tool|fileChange|mcp/i.test(type)) {
        const name = item.name || item.tool || type;
        const cmd = Array.isArray(item.command) ? item.command.join(' ') : (item.command || item.path || '');
        broker.updateStream(threadId, s => {
          s.tools.push({ id: item.id || name, name, summary: String(cmd).slice(0, 120) });
          s.label = `正在执行 ${name}${cmd ? ' · ' + String(cmd).slice(0, 40) : ''}`;
        });
      }
    } else if (method === 'turn/completed') {
      const completed = params.turn?.id || params.turnId;
      const current = this.activeTurns.get(rawId);
      if (completed && current && current !== completed) return;
      this.activeTurns.delete(rawId);
      for (const k of Array.from(this.itemContextById.keys())) {
        if (k.startsWith(`${rawId}:`)) this.itemContextById.delete(k);
      }
      broker.clearInteraction(threadId, 'turn_completed');
      broker.endStream(threadId);
    }
  }

  unwrapCommand(cmdVal) {
    if (Array.isArray(cmdVal)) {
      if (
        cmdVal.length === 3
        && /^(?:\/(?:usr\/)?bin\/)?(?:ba|z|da|k|a)?sh$/i.test(String(cmdVal[0] || '').trim())
        && /^-[a-zA-Z]*c$/i.test(String(cmdVal[1] || '').trim())
      ) {
        return String(cmdVal[2] || '').trim();
      }
      return cmdVal.map(x => String(x || '')).join(' ').trim();
    }
    return String(cmdVal || '').trim();
  }

  handleServerRequest(msg) {
    const params = msg.params || {};
    const rawId = params.threadId || params.thread_id || params.conversationId || params.conversation_id || '';
    const threadId = rawId ? `${this.agent.id}:${rawId}` : `${this.agent.id}:unknown`;

    const proc = this.proc;
    const reply = obj => {
      if (this.proc !== proc) throw new Error('App-Server 已切换，请刷新任务状态');
      this.write(obj);
    };

    if (msg.method === 'item/commandExecution/requestApproval') {
      const cachedItem = (rawId && params.itemId) ? this.itemContextById.get(`${rawId}:${params.itemId}`) : null;
      const cmd = this.unwrapCommand(params.command ?? cachedItem?.command ?? '');
      const effCwd = params.cwd || cachedItem?.cwd || '';
      const detail = [cmd, effCwd ? `目录: ${effCwd}` : '', params.reason || ''].filter(Boolean).join('\n');
      broker.registerInteraction(threadId, {
        kind: 'permission',
        agentId: this.agent.id,
        toolName: 'command_execution',
        rawCommand: cmd,
        targetPaths: effCwd ? [effCwd] : [],
        rawInput: { ...params, ...(effCwd ? { cwd: effCwd } : {}) },
        title: `${this.agent.name} 请求执行命令权限`,
        detail: detail || '请求执行 Shell 命令',
        options: [
          { id: 'accept', label: '允许本次', style: 'primary' },
          { id: 'acceptForSession', label: '本会话允许', style: 'secondary' },
          { id: 'decline', label: '拒绝', style: 'danger' },
          { id: 'cancel', label: '中止任务', style: 'danger' }
        ]
      }, response => {
        if (response?.cancelled) {
          reply({ jsonrpc: '2.0', id: msg.id, result: { decision: 'cancel' } });
          return;
        }
        const raw = String(response?.optionId || response?.decision || '').trim();
        const valid = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);
        const decision = valid.has(raw) ? raw : 'decline';
        reply({ jsonrpc: '2.0', id: msg.id, result: { decision } });
      });
      return;
    }

    if (msg.method === 'item/fileChange/requestApproval') {
      const targetPaths = [];
      const addPath = p => {
        if (typeof p === 'string' && p.trim() && !targetPaths.includes(p.trim())) targetPaths.push(p.trim());
      };
      const cachedItem = (rawId && params.itemId) ? this.itemContextById.get(`${rawId}:${params.itemId}`) : null;
      if (Array.isArray(cachedItem?.changes)) {
        for (const ch of cachedItem.changes) addPath(typeof ch === 'string' ? ch : ch?.path);
      }
      if (Array.isArray(params.changes)) {
        for (const ch of params.changes) addPath(typeof ch === 'string' ? ch : ch?.path);
      }
      if (params.fileChanges && typeof params.fileChanges === 'object' && !Array.isArray(params.fileChanges)) {
        for (const k of Object.keys(params.fileChanges)) addPath(k);
      }
      if (Array.isArray(params.paths)) params.paths.forEach(addPath);
      if (Array.isArray(params.files)) params.files.forEach(f => addPath(typeof f === 'string' ? f : f?.path));
      if (params.grantRoot) addPath(params.grantRoot);
      const detail = [
        targetPaths.length ? `文件: ${targetPaths.slice(0, 6).join(', ')}` : (params.grantRoot ? `目录: ${params.grantRoot}` : ''),
        params.reason || '请求修改文件'
      ].filter(Boolean).join('\n');
      broker.registerInteraction(threadId, {
        kind: 'permission',
        agentId: this.agent.id,
        toolName: 'file_change',
        isWriteOp: true,
        targetPaths,
        rawInput: { ...params, ...(cachedItem?.changes ? { changes: cachedItem.changes } : {}) },
        title: `${this.agent.name} 请求修改文件权限`,
        detail,
        options: [
          { id: 'accept', label: '允许修改', style: 'primary' },
          { id: 'acceptForSession', label: '本会话允许', style: 'secondary' },
          { id: 'decline', label: '拒绝', style: 'danger' },
          { id: 'cancel', label: '中止任务', style: 'danger' }
        ]
      }, response => {
        if (response?.cancelled) {
          reply({ jsonrpc: '2.0', id: msg.id, result: { decision: 'cancel' } });
          return;
        }
        const raw = String(response?.optionId || response?.decision || '').trim();
        const valid = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);
        const decision = valid.has(raw) ? raw : 'decline';
        reply({ jsonrpc: '2.0', id: msg.id, result: { decision } });
      });
      return;
    }

    if (msg.method === 'item/permissions/requestApproval') {
      const detail = [params.reason || '请求扩展目录/网络权限', params.cwd ? `目录: ${params.cwd}` : '', JSON.stringify(params.permissions || {}).slice(0, 260)].filter(Boolean).join('\n');
      broker.registerInteraction(threadId, {
        kind: 'permission',
        agentId: this.agent.id,
        toolName: 'permissions',
        isWriteOp: true,
        targetPaths: params.cwd ? [params.cwd] : [],
        rawInput: params,
        title: `${this.agent.name} 请求扩展权限`,
        detail,
        options: [
          { id: 'turn', label: '批准本次', style: 'primary' },
          { id: 'session', label: '本会话批准', style: 'secondary' },
          { id: 'deny', label: '拒绝', style: 'danger' }
        ]
      }, response => {
        const opt = response?.cancelled ? 'deny' : (response?.optionId || 'deny');
        const approved = opt === 'turn' || opt === 'session';
        reply({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            permissions: approved ? (params.permissions || {}) : {},
            scope: opt === 'session' ? 'session' : 'turn'
          }
        });
      });
      return;
    }

    if (msg.method === 'mcpServer/elicitation/request') {
      const serverName = String(params.serverName || params.server || 'MCP').trim();
      const message = String(params.message || params.prompt || 'MCP 服务请求交互确认').trim();
      broker.registerInteraction(threadId, {
        kind: 'question',
        source: 'codex_mcp_elicitation',
        agentId: this.agent.id,
        allowAutoApprove: false,
        title: `${this.agent.name} MCP 确认 · ${serverName}`,
        detail: message.slice(0, 600),
        rawInput: params,
        options: [
          { id: 'accept', label: '同意', style: 'primary' },
          { id: 'decline', label: '拒绝', style: 'danger' },
          { id: 'cancel', label: '取消', style: 'secondary' }
        ]
      }, response => {
        const action = response?.cancelled
          ? 'cancel'
          : (['accept', 'decline', 'cancel'].includes(response?.optionId) ? response.optionId : 'decline');
        reply({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            action,
            ...(action === 'accept' && response?.content !== undefined ? { content: response.content } : {})
          }
        });
      });
      return;
    }

    if (msg.method === 'item/tool/requestUserInput') {
      const qs = Array.isArray(params.questions) ? params.questions : [];
      const questions = qs.map((q, idx) => ({
        id: q.id || `q_${idx}`,
        header: q.header || '',
        question: q.question || '请回复 Agent 提问',
        options: Array.isArray(q.options) ? q.options.map(o => ({ label: o.label || String(o), description: o.description || '' })) : []
      }));
      const detail = questions.map(q => q.question).join('\n');
      broker.registerInteraction(threadId, {
        kind: 'user_input',
        agentId: this.agent.id,
        allowAutoApprove: false,
        title: `${this.agent.name} 需要你回答问题`,
        detail,
        questions
      }, response => {
        const answers = {};
        if (response?.answers && typeof response.answers === 'object') {
          for (const q of questions) {
            const val = response.answers[q.id];
            const arr = Array.isArray(val) ? val : (val ? [String(val)] : []);
            answers[q.id] = { answers: arr };
          }
        } else {
          const fallbackText = response?.text || response?.optionId || (response?.cancelled ? '跳过' : '继续');
          for (const q of questions) {
            answers[q.id] = { answers: [String(fallbackText)] };
          }
        }
        reply({ jsonrpc: '2.0', id: msg.id, result: { answers } });
      });
      return;
    }

    if (msg.method === 'execCommandApproval' || msg.method === 'applyPatchApproval') {
      const cmd = this.unwrapCommand(params.command ?? params.reason ?? msg.method);
      const isPatch = msg.method === 'applyPatchApproval';
      const targetPaths = [];
      if (isPatch && params.fileChanges && typeof params.fileChanges === 'object' && !Array.isArray(params.fileChanges)) {
        for (const p of Object.keys(params.fileChanges)) {
          if (p) targetPaths.push(p);
        }
      }
      if (params.cwd) targetPaths.push(params.cwd);
      broker.registerInteraction(threadId, {
        kind: 'permission',
        agentId: this.agent.id,
        toolName: msg.method,
        rawCommand: isPatch ? '' : cmd,
        isWriteOp: isPatch,
        targetPaths,
        rawInput: params,
        title: `${this.agent.name} 请求执行批准`,
        detail: String(cmd).slice(0, 320),
        options: [
          { id: 'approved', label: '允许本次', style: 'primary' },
          { id: 'approved_for_session', label: '本会话允许', style: 'secondary' },
          { id: 'denied', label: '拒绝', style: 'danger' },
          { id: 'abort', label: '中止', style: 'danger' }
        ]
      }, response => {
        if (response?.cancelled) {
          reply({ jsonrpc: '2.0', id: msg.id, result: { decision: 'abort' } });
          return;
        }
        const raw = String(response?.optionId || response?.decision || '').trim();
        const valid = new Set(['approved', 'approved_for_session', 'denied', 'abort']);
        const decision = valid.has(raw) ? raw : 'denied';
        reply({ jsonrpc: '2.0', id: msg.id, result: { decision } });
      });
      return;
    }

    try {
      reply({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Unsupported server request: ${msg.method}` }
      });
    } catch {}
  }

  async ensureThreadResumed(rawId, cwd, retried = false) {
    if (this.resumedThreads.has(rawId)) return;
    const workdir = (cwd && cwd !== '~') ? broker.resolveAccessibleWorkdir(cwd) : undefined;
    try {
      await this.rpc('thread/resume', {
        threadId: rawId,
        ...(workdir ? { cwd: workdir } : {})
      }, 25000);
      this.resumedThreads.add(rawId);
    } catch (err) {
      // Only retry a refused resume. Never terminate the desktop writer, which
      // can own other live sessions and outstanding approvals.
      if (/already has an active writer/i.test(err.message)) {
        if (retried) throw new Error('该会话正由其他窗口写入（active writer），请在原窗口继续或稍后重试');
        const proc = this.proc;
        await new Promise(r => setTimeout(r, 900));
        if (this.proc !== proc) throw new Error('App-Server 已切换，请刷新后重试');
        return this.ensureThreadResumed(rawId, cwd, true);
      }
      throw err;
    }
  }

  async rpcWithGuardrailedPolicy(method, baseParams, { isExternalGroup = false, timeoutMs = 25000 } = {}) {
    const fullParams = {
      ...baseParams,
      approvalPolicy: 'untrusted',
      approvalsReviewer: 'user'
    };
    try {
      return await this.rpc(method, fullParams, timeoutMs);
    } catch (err) {
      const msg = String(err?.message || '');
      if (!/(?:unknown|unsupported|unexpected|unrecognized) (?:field|parameter|argument)/i.test(msg)) throw err;
      if (/approvalsReviewer/i.test(msg)) {
        const withoutReviewer = { ...baseParams, approvalPolicy: 'untrusted' };
        return await this.rpc(method, withoutReviewer, timeoutMs);
      }
      // Fail-Closed for external_group: NEVER strip approvalPolicy='untrusted'!
      if (!isExternalGroup && /approvalPolicy/i.test(msg)) {
        return await this.rpc(method, baseParams, timeoutMs);
      }
      throw err;
    }
  }

  async sendPrompt(options) {
    const { rawId } = options;
    if (!rawId) return this._dispatchPrompt(options);
    if (this.dispatching.has(rawId)) throw new Error('当前会话正在提交指令，请稍后重试');
    this.dispatching.add(rawId);
    try {
      return await this._dispatchPrompt(options);
    } finally {
      this.dispatching.delete(rawId);
    }
  }

  async _dispatchPrompt({ rawId, cwd, text, attachments = [], projectName = '', modelOverride = '', threadContext = null }) {
    await this.ensureStarted();
    const hasExplicitCwd = Boolean(cwd && cwd !== '~');
    const workdir = broker.resolveAccessibleWorkdir(cwd);
    const isExternalGroup = threadContext?.audience === 'external_group' || Boolean(threadContext?.taintedExternal);
    const targetModel = String(modelOverride || this.agent.defaultModel || '').trim();
    let tid = rawId;

    if (!tid) {
      if (workdir && workdir !== os.homedir()) {
        ensureCodexProjectRoot(this.agent.codexHome, workdir, projectName);
      }
      const startParams = {
        cwd: workdir,
        ...(targetModel ? { model: targetModel } : {})
      };
      const started = await this.rpcWithGuardrailedPolicy('thread/start', startParams, { isExternalGroup, timeoutMs: 25000 });
      tid = started?.thread?.id || started?.threadId;
      if (!tid) throw new Error(`${this.agent.name} thread/start 未返回 threadId`);
      this.resumedThreads.add(tid);
    } else {
      await this.ensureThreadResumed(tid, hasExplicitCwd ? workdir : undefined);
    }

    const threadId = `${this.agent.id}:${tid}`;
    if (threadContext && typeof threadContext === 'object') {
      broker.setThreadContext(threadId, { ...threadContext, agentId: this.agent.id });
    } else if (!broker.getThreadContext(threadId)) {
      broker.setThreadContext(threadId, { audience: 'owner_console', callerRole: 'owner', agentId: this.agent.id });
    }
    const effectiveCtx = broker.getThreadContext(threadId);
    const effectiveExternal = isExternalGroup || effectiveCtx?.audience === 'external_group' || Boolean(effectiveCtx?.taintedExternal);

    const input = [{ type: 'text', text }];
    for (const att of attachments || []) {
      if (!att.path) continue;
      if (att.kind === 'image') {
        input.push({ type: 'localImage', path: att.path });
      } else if (att.kind === 'audio') {
        input.push({ type: 'localAudio', path: att.path });
      } else {
        input.push({ type: 'mention', name: att.name || 'file', path: att.path });
      }
    }

    // If a turn is already active on this thread, steer it mid-flight!
    const existingTurnId = this.activeTurns.get(tid);
    if (existingTurnId) {
      try {
        await this.rpc('turn/steer', {
          threadId: tid,
          expectedTurnId: existingTurnId,
          input
        }, 20000);
        return { ok: true, threadId: tid, turnId: existingTurnId, steered: true };
      } catch (err) {
        // A lost acknowledgement does not mean the input was rejected.
        if (!/no active turn|turn (?:has )?already (?:completed|finished)/i.test(err.message)) throw err;
        const current = this.activeTurns.get(tid);
        if (current && current !== existingTurnId) throw err;
        this.activeTurns.delete(tid);
      }
    }

    broker.startStream(threadId, { label: `${this.agent.name}${targetModel ? ' (' + targetModel + ')' : ''} 正在启动执行…` });
    let turnRes;
    try {
      const turnParams = {
        threadId: tid,
        input,
        ...(targetModel ? { model: targetModel } : {})
      };
      turnRes = await this.rpcWithGuardrailedPolicy('turn/start', turnParams, { isExternalGroup: effectiveExternal, timeoutMs: 30000 });
    } catch (err) {
      broker.clearInteraction(threadId, 'turn_start_failed');
      broker.endStream(threadId);
      throw err;
    }
    const turnId = turnRes?.turn?.id || turnRes?.turnId || null;
    if (turnId) this.activeTurns.set(tid, turnId);
    return { ok: true, threadId: tid, turnId };
  }

  async cancelTurn(rawId) {
    const threadId = `${this.agent.id}:${rawId}`;
    broker.clearInteraction(threadId, 'user_cancelled');
    const turnId = this.activeTurns.get(rawId);
    if (!this.proc || !turnId) {
      broker.endStream(threadId);
      return { ok: false, error: '当前没有由 App-Server 托管的活动轮次' };
    }
    try {
      await this.rpc('turn/interrupt', { threadId: rawId, turnId }, 15000);
      if (this.activeTurns.get(rawId) === turnId) {
        this.activeTurns.delete(rawId);
        broker.endStream(threadId);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  getLifecycleInfo() {
    const pendingInteractions = broker.getAllInteractions().filter(p => String(p.threadId || '').startsWith(`${this.agent.id}:`)).length;
    return {
      agentType: this.agent.id,
      displayName: this.agent.name,
      running: Boolean(this.proc && !this.proc.killed),
      pid: this.proc?.pid || null,
      activeTurns: this.activeTurns.size,
      loadedSessions: this.resumedThreads.size,
      pendingInteractions,
      lastActivityAt: this.lastActivityAt,
      startedAt: this.startedAt,
      resumable: true
    };
  }

  shutdown(reason = 'hibernated') {
    if (!this.proc || this.proc.killed) return { ok: true, stopped: false };
    if (this.activeTurns.size > 0 || this.dispatching.size > 0) return { ok: false, stopped: false, reason: 'active_turns_in_flight' };
    const pending = broker.getAllInteractions().some(p => String(p.threadId || '').startsWith(`${this.agent.id}:`));
    if (pending) return { ok: false, stopped: false, reason: 'pending_interaction' };
    const target = this.proc;
    this.proc = null;
    this.readyPromise = null;
    this.resumedThreads.clear();
    try { target.kill('SIGTERM'); } catch {}
    return { ok: true, stopped: true, reason };
  }
}

const clients = new Map(); // agent.id -> CodexAppServerClient

function getClient(agent) {
  let c = clients.get(agent.id);
  if (!c) {
    c = new CodexAppServerClient(agent);
    clients.set(agent.id, c);
  }
  return c;
}

function getAllClients() {
  return Array.from(clients.values());
}

module.exports = {
  getClient,
  getAllClients
};
