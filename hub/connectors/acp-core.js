'use strict';

/**
 * Co_Agents Unified ACP (Agent Client Protocol) Core
 * Powers Antigravity, DeepSeek Harness (dsh --profile acp), WorkBuddy (CodeBuddy --acp),
 * and any future JSON-RPC 2.0 ACP-compliant CLI agent through lightweight Dialect adapters.
 *
 * Design highlights adapted from stablyai/orca:
 * - Dialect-normalized tool updates, permission/question classification & security warnings
 * - Quota / rate-limit notice extraction (resetsAt timestamp parsing)
 * - Capability-aware multimodal prompt assembly
 * - Clean lifecycle inspection & safe idle hibernation support
 */

const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const broker = require('../interactive-broker');

function mapAcpOptionLabel(opt) {
  const kind = String(opt?.kind || '').toLowerCase();
  const name = String(opt?.name || opt?.label || '');
  if (kind === 'allow_once') return { label: '允许本次', style: 'primary' };
  if (kind === 'allow_always') return { label: '始终允许', style: 'secondary' };
  if (kind === 'reject_once') return { label: '拒绝本次', style: 'danger' };
  if (kind === 'reject_always') return { label: '始终拒绝', style: 'danger' };
  if (/allow|approve|yes/i.test(name)) return { label: name || '允许', style: 'primary' };
  if (/reject|deny|no|cancel/i.test(name)) return { label: name || '拒绝', style: 'danger' };
  return { label: name || opt?.optionId || '确认', style: 'secondary' };
}

function buildAcpResult(options, response) {
  if (response?.cancelled) return { outcome: { outcome: 'cancelled' } };
  const choice = response?.optionId || response?.decision;
  // Keep the standard ACP aliases, but never infer consent from an empty,
  // unknown or missing reject option.
  const option = choice && (options.find(o => o.id === choice)
    || (['allow_once', 'reject_once'].includes(choice) && options.find(o => o.kind === choice)));
  return option?.id
    ? { outcome: { outcome: 'selected', optionId: option.id } }
    : { outcome: { outcome: 'cancelled' } };
}

function summarizeToolInput(tc) {
  if (!tc) return '';
  const parts = [];
  const raw = tc.rawInput || tc.args || {};
  const summary = (raw && typeof raw === 'object')
    ? String(raw.toolSummary || raw.Description || raw.description || '').trim()
    : '';
  const cmd = (raw && typeof raw === 'object')
    ? (raw.command || raw.CommandLine || raw.command_line || raw.commandLine || raw.cmd)
    : null;
  const cmdStr = cmd ? (Array.isArray(cmd) ? cmd.join(' ') : String(cmd)).trim() : '';
  const p = (raw && typeof raw === 'object')
    ? String(raw.path || raw.Path || raw.TargetFile || raw.file || raw.cwd || raw.Cwd || '').trim()
    : '';
  const titleStr = String(tc.title || '').trim();

  if (summary) parts.push(`用途：${summary}`);
  if (cmdStr) {
    parts.push(cmdStr);
  } else if (titleStr) {
    parts.push(titleStr);
  }
  if (titleStr && cmdStr && !cmdStr.includes(titleStr) && !titleStr.includes(cmdStr.slice(0, 48))) {
    parts.unshift(titleStr);
  }
  if (p && p !== cmdStr && !parts.some(x => x.includes(p))) {
    parts.push(`路径：${p}`);
  }
  if (!cmdStr && !p && !titleStr) {
    if (typeof raw === 'string' && raw.trim()) parts.push(raw.trim().slice(0, 320));
    else if (raw && typeof raw === 'object' && Object.keys(raw).length) parts.push(JSON.stringify(raw).slice(0, 320));
  }
  if (Array.isArray(tc.locations) && tc.locations.length) {
    const locs = tc.locations.map(l => l.path || l).filter(Boolean).join(', ');
    if (locs && !parts.some(x => x.includes(locs))) parts.push(`文件：${locs}`);
  }
  return parts.filter(Boolean).join('\n').slice(0, 500);
}

function extractAuditFields(tc, fallbackToolName = '') {
  const obj = (tc && typeof tc === 'object') ? tc : {};
  const rawIn = (obj.rawInput && typeof obj.rawInput === 'object')
    ? obj.rawInput
    : ((obj.args && typeof obj.args === 'object') ? obj.args : null);
  const toolName = String(fallbackToolName || obj.name || obj.title || '').trim();
  const cmdVal = rawIn
    ? (rawIn.command ?? rawIn.CommandLine ?? rawIn.command_line ?? rawIn.commandLine ?? rawIn.cmd)
    : null;
  const rawCommand = cmdVal !== undefined && cmdVal !== null
    ? (Array.isArray(cmdVal) ? cmdVal.join(' ') : String(cmdVal)).trim()
    : '';
  const targetPaths = [];
  const pushPath = v => {
    if (typeof v === 'string' && v.trim() && !targetPaths.includes(v.trim())) targetPaths.push(v.trim());
  };
  const toolKind = String(obj.kind || '').trim().toLowerCase();
  if (rawIn) {
    for (const k of ['path', 'Path', 'TargetFile', 'AbsolutePath', 'file', 'filePath', 'file_path', 'target', 'dest', 'destination', 'cwd', 'Cwd', 'WorkingDirectory', 'grantRoot']) {
      pushPath(rawIn[k]);
    }
    if (rawIn.fileChanges && typeof rawIn.fileChanges === 'object' && !Array.isArray(rawIn.fileChanges)) {
      for (const p of Object.keys(rawIn.fileChanges)) pushPath(p);
    }
    if (Array.isArray(rawIn.changes)) {
      for (const c of rawIn.changes) pushPath(typeof c === 'string' ? c : c?.path);
    }
  }
  if (Array.isArray(obj.locations)) {
    for (const loc of obj.locations) pushPath(typeof loc === 'string' ? loc : loc?.path);
  }
  const isWriteOp = toolKind === 'edit'
    || toolKind === 'delete'
    || toolKind === 'move'
    || /^(?:write|write_file|write_to_file|edit|edit_file|multi_?edit|create|create_file|replace|replace_file_content|multi_replace_file_content|str_replace|apply_patch|patch|delete|delete_file|remove|remove_file|move|move_file|rename|rename_file)(?:$|[_\s-])/i.test(toolName);
  return {
    toolName,
    toolKind: toolKind || undefined,
    rawCommand,
    targetPaths,
    rawInput: obj.rawInput !== undefined ? obj.rawInput : obj.args,
    isWriteOp
  };
}

class AcpClient {
  constructor(options = {}) {
    this.agentType = options.agentType || 'acp';
    this.displayName = options.displayName || 'ACP Agent';
    this.dialect = options.dialect || {};
    this.resolveLaunch = options.resolveLaunch; // () => { command, args, env, cwd } | null
    this.initTimeoutMs = options.initTimeoutMs || 15000;
    this.onQuotaEvent = options.onQuotaEvent || null;

    this.proc = null;
    this.readyPromise = null;
    this.agentCapabilities = null;
    this.agentInfo = null;
    this.nextId = 1;
    this.pendingRpc = new Map(); // id -> { resolve, reject, timer, method }
    this.loadedSessions = new Set();
    this.sessionToThread = new Map(); // sessionId -> threadId
    this.activeTurns = new Map(); // sessionId -> current prompt token
    this.loadingSessions = new Set();
    this.buf = '';
    this.lastActivityAt = 0;
    this.startedAt = 0;
    this.launchArgs = [];
    this.lastAgentConfig = null;
    this.sessionAppliedDefaults = new Map(); // sessionId -> { model, mode }
  }

  setQuotaListener(fn) {
    this.onQuotaEvent = fn;
  }

  isAvailable(agentConfig) {
    try {
      const spec = this.resolveLaunch ? this.resolveLaunch(agentConfig) : null;
      return Boolean(spec && spec.command && fs.existsSync(spec.command));
    } catch {
      return false;
    }
  }

  ensureStarted(agentConfig) {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      this.lastActivityAt = Date.now();
      return this.readyPromise;
    }

    const spec = this.resolveLaunch ? this.resolveLaunch(agentConfig) : null;
    if (!spec || !spec.command || !fs.existsSync(spec.command)) {
      return Promise.reject(new Error(`未找到 ${this.displayName} ACP 可执行文件`));
    }

    this.loadedSessions.clear();
    this.sessionAppliedDefaults.clear();
    this.activeTurns.clear();
    this.buf = '';

    const proc = spawn(spec.command, spec.args || [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: spec.cwd || os.homedir(),
      env: { ...process.env, HOME: os.homedir(), ...(spec.env || {}) }
    });
    this.proc = proc;
    this.launchArgs = Array.isArray(spec.args) ? [...spec.args] : [];
    this.lastAgentConfig = agentConfig || null;
    this.startedAt = Date.now();
    this.lastActivityAt = Date.now();

    proc.stdout.on('data', chunk => {
      if (this.proc !== proc) return;
      this.lastActivityAt = Date.now();
      this.buf += chunk.toString('utf8');
      const lines = this.buf.split('\n');
      this.buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          this.handleMessage(JSON.parse(trimmed));
        } catch {
          // ignore non-JSON diagnostic lines on stdout
        }
      }
    });

    proc.stderr.on('data', chunk => {
      const s = chunk.toString('utf8').trim();
      if (s && /error|fatal|panic|unauthorized|auth/i.test(s)) {
        console.error(`[ACP ${this.agentType} stderr]`, s.slice(0, 300));
      }
    });

    proc.on('close', code => {
      if (this.proc && this.proc !== proc) return;
      if (this.proc === proc) {
        this.proc = null;
        this.readyPromise = null;
        this.agentCapabilities = null;
      }
      this.loadedSessions.clear();
      this.activeTurns.clear();
      for (const [id, entry] of this.pendingRpc.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${this.displayName} ACP 进程已退出 (code ${code})`));
        this.pendingRpc.delete(id);
      }
      for (const threadId of this.sessionToThread.values()) {
        broker.clearInteraction(threadId, 'process_exited');
        broker.endStream(threadId);
      }
    });

    proc.on('error', err => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.readyPromise = null;
      for (const [id, entry] of this.pendingRpc.entries()) {
        clearTimeout(entry.timer);
        entry.reject(err);
        this.pendingRpc.delete(id);
      }
    });

    this.readyPromise = this.rpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false
      }
    }, this.initTimeoutMs).then(res => {
      this.agentCapabilities = res?.agentCapabilities || null;
      this.agentInfo = res?.agentInfo || null;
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
      throw new Error(`${this.displayName} ACP stdin 不可用`);
    }
    this.lastActivityAt = Date.now();
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  rpc(method, params, timeoutMs = 600000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            this.pendingRpc.delete(id);
            reject(new Error(`${this.displayName} ACP RPC ${method} 超时`));
          }, timeoutMs)
        : null;
      this.pendingRpc.set(id, { resolve, reject, timer, method });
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
        const formatted = this.dialect.formatError
          ? this.dialect.formatError(msg.error)
          : (msg.error.message || JSON.stringify(msg.error));
        const err = new Error(formatted);
        err.rpcError = msg.error;
        if (this.dialect.classifyError) {
          err.classification = this.dialect.classifyError(msg.error, Date.now());
          if (err.classification?.stopReason === 'rate_limit') {
            this.onQuotaEvent?.({
              agentType: this.agentType,
              status: 'rate_limited',
              resetsAt: err.classification.resetsAt || null,
              message: formatted,
              observedAt: Date.now()
            });
          }
        }
        entry.reject(err);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.id !== undefined && msg.method) {
      this.handleServerRequest(msg);
      return;
    }

    if (msg.method === 'session/update') {
      this.handleSessionUpdate(msg.params || {});
    }
  }

  handleSessionUpdate(params) {
    const sid = params.sessionId;
    const threadId = this.sessionToThread.get(sid) || `${this.agentType}:${sid}`;
    let u = params.update || {};
    const kind = u.sessionUpdate;

    if (kind === 'agent_thought_chunk') {
      const txt = u.content?.text || '';
      if (txt) {
        broker.updateStream(threadId, s => {
          s.thinking += txt;
          if (!s.tools.length) s.label = `${this.displayName} 正在思考中…`;
        });
      }
      return;
    }

    if (kind === 'agent_message_chunk') {
      const txt = u.content?.text || '';
      if (txt) {
        // Check dialect-specific quota exhaustion notices embedded as assistant text
        if (this.dialect.parseQuotaNotice) {
          const quota = this.dialect.parseQuotaNotice(txt, Date.now());
          if (quota) {
            this.onQuotaEvent?.({
              agentType: this.agentType,
              threadId,
              status: 'rate_limited',
              resetsAt: quota.resetsAt || null,
              message: txt.trim().slice(0, 240),
              observedAt: Date.now()
            });
          }
        }
        broker.updateStream(threadId, s => {
          s.text += txt;
          s.label = `${this.displayName} 正在生成回复…`;
        });
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      if (this.dialect.normalizeToolUpdate) {
        u = this.dialect.normalizeToolUpdate(u);
      }
      const name = (this.dialect.extractToolName && this.dialect.extractToolName(u)) || u.name || u.title || 'tool';
      const rawIn = (u.rawInput && typeof u.rawInput === 'object') ? u.rawInput : {};
      let focusOrStep = '';
      if (name === 'update_focus' && rawIn.focus) {
        focusOrStep = String(rawIn.focus).trim().slice(0, 80);
      } else if (name === 'update_steps' && rawIn.steps) {
        try {
          const stepsArr = Array.isArray(rawIn.steps) ? rawIn.steps : JSON.parse(String(rawIn.steps));
          if (Array.isArray(stepsArr)) {
            const active = stepsArr.find(it => it && it.status === 'in_progress' && it.title)
              || stepsArr.slice().reverse().find(it => it && it.status === 'done' && it.title);
            if (active?.title) focusOrStep = String(active.title).trim().slice(0, 80);
          }
        } catch {}
      }
      const summary = focusOrStep || summarizeToolInput(u).slice(0, 120);
      const tcId = u.toolCallId || name;
      broker.updateStream(threadId, s => {
        const existing = s.tools.find(t => t.id === tcId);
        if (existing) {
          existing.name = name;
          if (summary) existing.summary = summary;
          if (u.status) existing.status = u.status;
        } else {
          s.tools.push({ id: tcId, name, summary, status: u.status || 'running' });
        }
        s.label = focusOrStep || `正在执行 ${name}${summary ? ' · ' + summary.slice(0, 40) : ''}`;
      });
      return;
    }

    if (kind === 'plan') {
      broker.updateStream(threadId, { label: `${this.displayName} 正在更新执行计划…` });
    }
  }

  handleServerRequest(msg) {
    const params = msg.params || {};
    const sid = params.sessionId;
    const threadId = this.sessionToThread.get(sid) || `${this.agentType}:${sid || 'unknown'}`;
    const proc = this.proc;
    const reply = result => {
      if (this.proc !== proc) throw new Error('ACP 进程已切换，请刷新任务状态');
      this.write({ jsonrpc: '2.0', id: msg.id, result });
    };

    // 1. Dialect-specialized request handling (e.g. Antigravity interaction_ question or security warning)
    if (this.dialect.classifyServerRequest) {
      const classified = this.dialect.classifyServerRequest(msg.method, params, {
        displayName: this.displayName,
        mapOptionLabel: mapAcpOptionLabel,
        summarizeToolInput
      });
      if (classified) {
        broker.registerInteraction(threadId, classified.payload, response => {
          reply(classified.buildResult(response));
        });
        return;
      }
    }

    // 2. Standard ACP session/request_permission
    if (msg.method === 'session/request_permission') {
      const tc = this.dialect.normalizeToolUpdate
        ? this.dialect.normalizeToolUpdate(params.toolCall || {})
        : (params.toolCall || {});
      const rawOptions = Array.isArray(params.options) ? params.options : [];
      const options = rawOptions.map(o => {
        const mapped = mapAcpOptionLabel(o);
        return {
          id: o.optionId || o.id || o.kind,
          kind: o.kind,
          label: mapped.label,
          style: mapped.style
        };
      });
      if (!options.length) {
        options.push(
          { id: 'allow_once', label: '允许本次', style: 'primary' },
          { id: 'reject_once', label: '拒绝', style: 'danger' }
        );
      }

      const toolName = (this.dialect.extractToolName && this.dialect.extractToolName(tc)) || tc.name || '';
      const rawIn = tc.rawInput || tc.args || {};
      const toolSummary = (rawIn && typeof rawIn === 'object')
        ? String(rawIn.toolSummary || rawIn.Description || '').trim()
        : '';
      const auditFields = extractAuditFields(tc, toolName);
      const detail = summarizeToolInput(tc) || toolName || '请求工具执行权限';
      const title = `${this.displayName} 请求权限批准${toolName ? ` · ${toolName}` : ''}`;

      broker.registerInteraction(threadId, {
        kind: 'permission',
        source: 'acp_permission',
        agentType: this.agentType,
        agentId: this.agentType,
        toolName: auditFields.toolName,
        rawCommand: auditFields.rawCommand,
        targetPaths: auditFields.targetPaths,
        rawInput: auditFields.rawInput,
        isWriteOp: auditFields.isWriteOp,
        toolSummary,
        title,
        detail,
        options
      }, response => {
        reply(buildAcpResult(options, response));
      });
      return;
    }

    // 3. Unsupported server request -> clean JSON-RPC method-not-found
    try {
      this.write({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not implemented by Co_Agents Hub: ${msg.method}` }
      });
    } catch {}
  }

  async applySessionDefaults(sessionId, sessionInfo, agentConfig, {
    isExternalGroup = false,
    modelOverride = '',
    approvalLevel = '',
    isCancelled
  } = {}) {
    const cfg = agentConfig || this.lastAgentConfig;
    if (!sessionId || !cfg || typeof cfg !== 'object' || isCancelled?.()) return;
    const applied = this.sessionAppliedDefaults.get(sessionId) || { model: '', mode: '' };

    const targetModel = String(modelOverride || cfg.defaultModel || '').trim();
    if (targetModel) {
      const currentModelId = sessionInfo?.models?.currentModelId || applied.model || '';
      if (currentModelId !== targetModel) {
        if (this.supportsSetModel !== false) {
          try {
            await this.rpc('session/set_model', { sessionId, modelId: targetModel }, 15000);
            applied.model = targetModel;
          } catch (err) {
            if (isCancelled?.()) return;
            if (/method not found/i.test(String(err?.message || err))) {
              this.supportsSetModel = false;
            }
            if (typeof this.dialect.buildModelConfigOptions === 'function') {
              const updates = this.dialect.buildModelConfigOptions(targetModel, sessionInfo?.configOptions || []);
              for (const upd of updates || []) {
                if (isCancelled?.()) return;
                try {
                  await this.rpc('session/set_config_option', { sessionId, configId: upd.configId, value: upd.value }, 15000);
                } catch {}
              }
              applied.model = targetModel;
            } else if (this.supportsSetModel !== false) {
              console.error(`[ACP ${this.agentType}] session/set_model(${targetModel}) failed:`, err?.message || err);
            }
          }
        }
      } else {
        applied.model = targetModel;
      }
    }

    if (isCancelled?.()) return;
    const effApproval = String(approvalLevel || cfg.approvalLevel || '').trim();
    const targetMode = typeof this.dialect.resolveApprovalMode === 'function'
      ? this.dialect.resolveApprovalMode(effApproval)
      : '';
    if (targetMode) {
      const currentModeId = sessionInfo?.modes?.currentModeId || applied.mode || '';
      if (currentModeId !== targetMode) {
        try {
          await this.rpc('session/set_mode', { sessionId, modeId: targetMode }, 15000);
          applied.mode = targetMode;
        } catch (err) {
          console.error(`[ACP ${this.agentType}] session/set_mode(${targetMode}) failed:`, err?.message || err);
          if (isExternalGroup || currentModeId === 'auto') {
            throw new Error(`无法将 ${this.displayName} 会话切换至受控审批模式 (${targetMode})，出于安全策略拒绝继续执行: ${err?.message || err}`);
          }
        }
      } else {
        applied.mode = targetMode;
      }
    }

    this.sessionAppliedDefaults.set(sessionId, applied);
  }

  async ensureSessionLoaded(sessionId, cwd, agentConfig, opts = {}) {
    if (this.loadedSessions.has(sessionId)) {
      // A previous run may have stopped after loading but before applying defaults.
      if (!this.sessionAppliedDefaults.has(sessionId) || opts.modelOverride || opts.approvalLevel) {
        await this.applySessionDefaults(sessionId, null, agentConfig, opts);
      }
      return;
    }
    const workdir = broker.resolveAccessibleWorkdir(cwd);
    const order = this.dialect.resumePreference === 'load'
      ? ['session/load', 'session/resume']
      : ['session/resume', 'session/load'];

    let lastErr = null;
    for (const method of order) {
      if (opts.isCancelled?.()) return;
      try {
        const res = await this.rpc(method, { sessionId, cwd: workdir, mcpServers: [] }, 25000);
        this.loadedSessions.add(sessionId);
        await this.applySessionDefaults(sessionId, res, agentConfig, opts);
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(`加载 ${this.displayName} 会话失败: ${lastErr?.message || 'unknown error'}`);
  }

  async createSession({ agentId, cwd, title, agentConfig, isExternalGroup = false, modelOverride = '', approvalLevel = '', threadContext = null, onSessionId = null, isCancelled }) {
    await this.ensureStarted(agentConfig);
    if (isCancelled?.()) return { ok: false, cancelled: true };
    const workdir = broker.resolveAccessibleWorkdir(cwd);
    const res = await this.rpc('session/new', { cwd: workdir, mcpServers: [] }, 25000);
    const sid = res?.sessionId;
    if (!sid) throw new Error(`${this.displayName} ACP session/new 未返回 sessionId`);
    const effectiveAgentId = agentId || this.agentType;
    const threadId = `${effectiveAgentId}:${sid}`;
    this.loadedSessions.add(sid);
    if (isCancelled?.()) return { ok: false, cancelled: true, sessionId: sid };
    this.sessionToThread.set(sid, threadId);
    // Register threadContext & notify parent collab/triage immediately BEFORE applySessionDefaults
    // so zero-window concurrent /api/bootstrap polls never see an unlinked shadow 1-seat office!
    if (threadContext && typeof threadContext === 'object') {
      broker.setThreadContext(threadId, { ...threadContext, agentId: effectiveAgentId });
    }
    try { onSessionId?.(sid); } catch {}
    await this.applySessionDefaults(sid, res, agentConfig, { isExternalGroup, modelOverride, approvalLevel, isCancelled });
    return { ok: true, sessionId: sid, title };
  }

  async sendPrompt({
    agentId,
    sessionId,
    cwd,
    text,
    attachments = [],
    agentConfig,
    modelOverride = '',
    approvalLevel = '',
    threadContext = null,
    isCancelled,
    onSessionId,
    onProgress,
    onDone
  }) {
    await this.ensureStarted(agentConfig);
    if (isCancelled?.()) return { ok: false, cancelled: true };
    const isExternalGroup = threadContext?.audience === 'external_group' || Boolean(threadContext?.taintedExternal);
    const sessionOpts = { isExternalGroup, modelOverride, approvalLevel, threadContext, onSessionId, isCancelled };
    let sid = sessionId;
    if (!sid) {
      const created = await this.createSession({ agentId, cwd, agentConfig, ...sessionOpts });
      if (isCancelled?.() || !created?.sessionId) return { ok: false, cancelled: true };
      sid = created.sessionId;
    } else {
      if (this.loadingSessions.has(sid) || this.activeTurns.has(sid)) {
        throw new Error('该会话正在执行任务，请先处理待确认事项或等待当前轮次结束');
      }
      this.loadingSessions.add(sid);
      try {
        await this.ensureSessionLoaded(sid, cwd, agentConfig, sessionOpts);
        if (isCancelled?.()) return { ok: false, cancelled: true };
        try { onSessionId?.(sid); } catch {}
      } catch (err) {
        if (isCancelled?.()) return { ok: false, cancelled: true };
        // If dialect indicates session was lost or moved folders, surface clear message
        if (this.dialect.sessionLost?.(err)) {
          const created = await this.createSession({ agentId, cwd, agentConfig, ...sessionOpts });
          if (isCancelled?.() || !created?.sessionId) return { ok: false, cancelled: true };
          sid = created.sessionId;
        } else {
          throw err;
        }
      } finally {
        this.loadingSessions.delete(sessionId);
      }
    }

    // A cancelled load must not take ownership, start a stream or submit a prompt.
    if (isCancelled?.()) return { ok: false, cancelled: true };
    const effectiveAgentId = agentId || this.agentType;
    const threadId = `${effectiveAgentId}:${sid}`;
    this.sessionToThread.set(sid, threadId);
    if (threadContext && typeof threadContext === 'object') {
      broker.setThreadContext(threadId, { ...threadContext, agentId: effectiveAgentId });
    } else if (!broker.getThreadContext(threadId)) {
      broker.setThreadContext(threadId, { audience: 'owner_console', callerRole: 'owner', agentId: effectiveAgentId });
    }
    const turn = Symbol();
    this.activeTurns.set(sid, turn);
    broker.startStream(threadId, { label: `${this.displayName} 正在思考…` });

    // Optional progress bridge for collab/runner callers
    let progressListener = null;
    if (typeof onProgress === 'function') {
      progressListener = ev => {
        if (ev?.threadId !== threadId) return;
        const st = broker.getStream(threadId);
        if (st?.label) onProgress(st.label);
      };
      broker.on('change', progressListener);
    }

    const supportsImage = this.dialect.supportsImagePrompt !== false &&
      this.agentCapabilities?.promptCapabilities?.image !== false;
    const promptBlocks = [{ type: 'text', text }];
    if (supportsImage) {
      for (const att of attachments || []) {
        if (att.kind === 'image' && att.path && att.size <= 8 * 1024 * 1024) {
          try {
            const data = fs.readFileSync(att.path).toString('base64');
            promptBlocks.push({
              type: 'image',
              mimeType: att.mimeType || 'image/jpeg',
              data
            });
          } catch {}
        }
      }
    }

    const cleanup = reason => {
      if (progressListener) broker.off('change', progressListener);
      // A late cancelled turn must not clear the next turn's approvals.
      if (this.activeTurns.get(sid) !== turn) return null;
      this.activeTurns.delete(sid);
      const finalStream = broker.getStream(threadId);
      broker.clearInteraction(threadId, reason);
      broker.endStream(threadId);
      return finalStream;
    };

    const promise = this.rpc('session/prompt', {
      sessionId: sid,
      prompt: promptBlocks
    }, 30 * 60 * 1000).then(result => {
      const finalStream = cleanup('turn_completed');
      const outText = finalStream?.text || '';
      const quota = this.dialect.parseQuotaNotice ? this.dialect.parseQuotaNotice(outText, Date.now()) : null;
      const rawStopReason = String(result?.stopReason || 'end_turn');
      const stopReason = quota ? 'rate_limit' : rawStopReason;
      const nativeUsage = result?.usage || result?.tokenUsage || result?._meta?.usage || null;
      const streamTools = Array.isArray(finalStream?.tools) ? finalStream.tools : [];
      const cancelledWithoutOutput = !outText.trim() && /^(?:cancelled|canceled|aborted)$/i.test(rawStopReason);
      const turnOk = !cancelledWithoutOutput;
      const turnError = cancelledWithoutOutput
        ? `${this.displayName} 回合在工具调用阶段被取消或权限拒绝中断（无正文输出）`
        : undefined;
      onDone?.({
        ok: turnOk,
        sessionId: sid,
        stopReason,
        cancelled: cancelledWithoutOutput,
        rateLimited: Boolean(quota),
        resetsAt: quota?.resetsAt || null,
        usage: nativeUsage,
        text: outText,
        thinking: finalStream?.thinking,
        tools: streamTools,
        ...(turnError ? { error: turnError } : {})
      });
      return {
        ok: turnOk,
        sessionId: sid,
        stopReason,
        cancelled: cancelledWithoutOutput,
        rateLimited: Boolean(quota),
        resetsAt: quota?.resetsAt || null,
        usage: nativeUsage,
        text: outText,
        thinking: finalStream?.thinking,
        tools: streamTools,
        ...(turnError ? { error: turnError } : {}),
        result
      };
    }).catch(err => {
      const finalStream = cleanup('turn_failed');
      const rateLimited = err?.classification?.stopReason === 'rate_limit';
      onDone?.({
        ok: false,
        sessionId: sid,
        rateLimited,
        resetsAt: err?.classification?.resetsAt || null,
        error: err.message,
        text: finalStream?.text || ''
      });
      return {
        ok: false,
        sessionId: sid,
        rateLimited,
        resetsAt: err?.classification?.resetsAt || null,
        error: err.message
      };
    });

    // A later retry can have the same agent, office, step and SID. Only the
    // original turn may signal session/cancel or clear the broker's approvals.
    const cancel = () => this.activeTurns.get(sid) === turn
      ? this.cancelSession(effectiveAgentId, sid)
      : { ok: false, cancelled: false };
    return { ok: true, sessionId: sid, promise, cancel };
  }

  async cancelSession(agentId, sessionId) {
    const threadId = `${agentId || this.agentType}:${sessionId}`;
    broker.clearInteraction(threadId, 'user_cancelled');
    if (!this.proc || !this.loadedSessions.has(sessionId)) {
      broker.endStream(threadId);
      return { ok: false, error: `该 ${this.displayName} 会话不是由当前 ACP 控制面启动的，无法发送 session/cancel` };
    }
    this.notify('session/cancel', { sessionId });
    this.activeTurns.delete(sessionId);
    broker.endStream(threadId);
    return { ok: true };
  }

  getLifecycleInfo() {
    const pendingInteractions = broker.getAllInteractions().filter(p => p.agentType === this.agentType).length;
    return {
      agentType: this.agentType,
      displayName: this.displayName,
      running: Boolean(this.proc && !this.proc.killed),
      pid: this.proc?.pid || null,
      activeTurns: this.activeTurns.size,
      loadedSessions: this.loadedSessions.size,
      pendingInteractions,
      lastActivityAt: this.lastActivityAt,
      startedAt: this.startedAt,
      defaultModel: this.lastAgentConfig?.defaultModel || null,
      approvalLevel: this.lastAgentConfig?.approvalLevel || null,
      launchArgs: this.launchArgs,
      resumable: true
    };
  }

  shutdown(reason = 'hibernated') {
    if (!this.proc || this.proc.killed) return { ok: true, stopped: false };
    if (this.activeTurns.size > 0 || this.loadingSessions.size > 0) {
      return { ok: false, stopped: false, reason: 'active_turns_in_flight' };
    }
    const pending = broker.getAllInteractions().some(p => p.agentType === this.agentType);
    if (pending) {
      return { ok: false, stopped: false, reason: 'pending_interaction' };
    }
    const target = this.proc;
    this.proc = null;
    this.readyPromise = null;
    this.loadedSessions.clear();
    try { target.kill('SIGTERM'); } catch {}
    return { ok: true, stopped: true, reason };
  }
}

module.exports = {
  AcpClient,
  buildAcpResult,
  mapAcpOptionLabel,
  summarizeToolInput,
  extractAuditFields
};
