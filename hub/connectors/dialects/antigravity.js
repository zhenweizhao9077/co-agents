'use strict';

/**
 * Antigravity ACP Dialect (adapted from stablyai/orca antigravity-dialect.ts & antigravity-quota-notice.ts)
 * - Distinguishes interaction_* questions from regular permissions (never auto-approve)
 * - Extracts agy.security.warning metadata onto permission cards
 * - Normalizes capitalized Antigravity tool input/output keys (CommandLine/Cwd/combinedOutput)
 * - Parses quota exhaustion notices & exact resetsAt timestamps
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildAcpResult } = require('../acp-core');

const QUOTA_NOTICE_LEAD =
  /^\u26a0\s*(?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model)\b/i;
const QUOTA_WORDS =
  /(?:Individual quota reached|You have exhausted your (?:quota|capacity)|quota exceeded|rate limit exceeded|RESOURCE_EXHAUSTED)/i;

function parseRelativeResetWaitMs(text) {
  const m = String(text || '').match(/resets?\s+in\s+((?:\d+\s*[dhms]\s*)+)/i);
  if (!m) return null;
  let totalMs = 0;
  const partRe = /(\d+)\s*([dhms])/gi;
  let hit;
  while ((hit = partRe.exec(m[1])) !== null) {
    const val = Number(hit[1]);
    const unit = hit[2].toLowerCase();
    if (unit === 'd') totalMs += val * 86400 * 1000;
    else if (unit === 'h') totalMs += val * 3600 * 1000;
    else if (unit === 'm') totalMs += val * 60 * 1000;
    else if (unit === 's') totalMs += val * 1000;
  }
  return totalMs > 0 ? totalMs : null;
}

function findAgyBinary() {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy'
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  try {
    const found = execFileSync('which', ['agy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (found) return found;
  } catch {}
  return '';
}

function normalizeToolUpdate(update) {
  if (!update || typeof update !== 'object') return update;
  const rawIn = update.rawInput && typeof update.rawInput === 'object' ? update.rawInput : null;
  const rawOut = update.rawOutput && typeof update.rawOutput === 'object' ? update.rawOutput : null;

  let nextInput = update.rawInput;
  if (rawIn) {
    const command = rawIn.CommandLine ?? rawIn.command_line ?? rawIn.commandLine ?? rawIn.command;
    const cwd = rawIn.Cwd ?? rawIn.WorkingDirectory ?? rawIn.working_dir ?? rawIn.workingDir ?? rawIn.cwd;
    const targetFile = rawIn.TargetFile ?? rawIn.AbsolutePath ?? rawIn.Path ?? rawIn.path;
    if (command !== undefined) {
      nextInput = { ...rawIn, command, ...(cwd !== undefined ? { cwd } : {}) };
    } else if (targetFile !== undefined && rawIn.path === undefined) {
      nextInput = { ...rawIn, path: targetFile };
    }
  }

  let nextOutput = update.rawOutput;
  if (rawOut) {
    const stdout = rawOut.combinedOutput ?? rawOut.combined_output ?? rawOut.stdout;
    const exitCode = rawOut.exitCode ?? rawOut.exit_code;
    if (stdout !== undefined || exitCode !== undefined) {
      nextOutput = {
        ...rawOut,
        ...(stdout !== undefined ? { stdout } : {}),
        ...(exitCode !== undefined ? { exitCode } : {})
      };
    }
  }

  return {
    ...update,
    ...(nextInput !== update.rawInput ? { rawInput: nextInput } : {}),
    ...(nextOutput !== update.rawOutput ? { rawOutput: nextOutput } : {})
  };
}

function classifyServerRequest(method, params, helpers) {
  if (method !== 'session/request_permission') return null;
  const tc = normalizeToolUpdate(params?.toolCall || {});
  const rawOptions = Array.isArray(params?.options) ? params.options : [];
  const toolCallId = String(tc.toolCallId || '');

  // 1. Formless agent questions come through interaction_* toolCallId; never auto-approve
  if (toolCallId.startsWith('interaction_')) {
    const options = rawOptions.map(o => ({
      id: o.optionId || o.id,
      label: o.name || o.label || o.optionId,
      style: 'secondary'
    }));
    return {
      payload: {
        kind: 'question',
        source: 'acp_question',
        agentType: 'antigravity',
        allowAutoApprove: false,
        title: `Antigravity 提问：${tc.title || '请选择一个方案'}`,
        detail: helpers.summarizeToolInput(tc) || tc.title || '请做出选择以继续执行',
        options
      },
      buildResult: response => buildAcpResult(options, response)
    };
  }

  // 2. Capture upstream agy.security.warning as advisory metadata (do NOT blindly veto Hub Gate 1/2 policy)
  let upstreamSecurityHint = '';
  for (const o of rawOptions) {
    const warn = o?._meta?.['agy.security.warning'];
    if (warn) {
      const msg = String(warn.message || warn.title || '').trim();
      if (msg) {
        upstreamSecurityHint = msg.slice(0, 512);
        break;
      }
    }
  }

  const options = rawOptions.map(o => {
    const mapped = helpers.mapOptionLabel(o);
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

  const rawIn = (tc.rawInput && typeof tc.rawInput === 'object')
    ? tc.rawInput
    : ((tc.args && typeof tc.args === 'object') ? tc.args : {});
  const toolName = String(tc.name || tc.title || '').trim();
  const toolKind = String(tc.kind || '').trim().toLowerCase();
  const rawCmdVal = rawIn.command ?? rawIn.CommandLine ?? rawIn.command_line ?? rawIn.commandLine ?? rawIn.cmd;
  const rawCommand = rawCmdVal !== undefined && rawCmdVal !== null
    ? (Array.isArray(rawCmdVal) ? rawCmdVal.join(' ') : String(rawCmdVal)).trim()
    : '';
  const targetPaths = [];
  const pushPath = v => {
    if (typeof v === 'string' && v.trim() && !targetPaths.includes(v.trim())) targetPaths.push(v.trim());
  };
  for (const k of ['TargetFile', 'AbsolutePath', 'Path', 'path', 'file', 'filePath', 'file_path', 'target', 'dest', 'destination', 'Cwd', 'WorkingDirectory', 'cwd']) {
    pushPath(rawIn[k]);
  }
  if (Array.isArray(tc.locations)) {
    for (const l of tc.locations) pushPath(typeof l === 'string' ? l : l?.path);
  }
  const isWriteOp = toolKind === 'edit'
    || toolKind === 'delete'
    || toolKind === 'move'
    || /^(?:write|write_file|write_to_file|edit|edit_file|multi_?edit|create|create_file|replace|replace_file_content|multi_replace_file_content|str_replace|apply_patch|patch|delete|delete_file|remove|remove_file|move|move_file|rename|rename_file)(?:$|[_\s-])/i.test(toolName);

  const detail = helpers.summarizeToolInput(tc) || toolName || '请求工具执行权限';
  return {
    payload: {
      kind: 'permission',
      source: 'acp_permission',
      agentType: 'antigravity',
      toolName,
      toolKind: toolKind || undefined,
      rawCommand,
      targetPaths,
      rawInput: tc.rawInput !== undefined ? tc.rawInput : tc.args,
      isWriteOp,
      upstreamSecurityHint: upstreamSecurityHint || undefined,
      title: `Antigravity 请求权限批准${toolName ? ` · ${toolName}` : ''}`,
      detail: upstreamSecurityHint ? `${detail}\nℹ️ 底层提示：${upstreamSecurityHint}` : detail,
      options
    },
    buildResult: response => buildAcpResult(options, response)
  };
}

function parseQuotaNotice(text, nowMs = Date.now()) {
  const s = String(text || '');
  if (!s || s.length > 2048) return null;
  const line = s.trim();
  if (!line.includes('\n') && QUOTA_NOTICE_LEAD.test(line)) {
    const waitMs = parseRelativeResetWaitMs(line);
    return {
      stopReason: 'rate_limit',
      resetsAt: waitMs ? nowMs + waitMs : null
    };
  }
  return null;
}

function classifyError(rpcError, nowMs = Date.now()) {
  const words = [rpcError?.message, typeof rpcError?.data === 'string' ? rpcError.data : JSON.stringify(rpcError?.data || '')]
    .filter(Boolean)
    .join(' ');
  if (QUOTA_WORDS.test(words)) {
    const waitMs = parseRelativeResetWaitMs(words);
    return {
      stopReason: 'rate_limit',
      resetsAt: waitMs ? nowMs + waitMs : null
    };
  }
  if (/Corrupted thought signature/i.test(words)) {
    return { stopReason: 'corrupted_thought_signature' };
  }
  return null;
}

function normalizeApprovalLevel(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'turbo-unsafe' || s === 'turbo_unsafe' || s === 'dangerously-skip-permissions') {
    return 'turbo-unsafe';
  }
  if (s === 'turbo' || s === 'always-proceed' || s === 'always_proceed' || s === 'guardrailed-turbo' || s === 'guardrailed_turbo') {
    return 'turbo';
  }
  if (s === 'auto') return 'auto';
  if (s === 'accept-edits' || s === 'accept_edits') return 'accept-edits';
  if (s === 'plan') return 'plan';
  if (s === 'default' || s === 'request-review' || s === 'request_review') return 'default';
  return s;
}

function resolveApprovalMode(approvalLevel) {
  const norm = normalizeApprovalLevel(approvalLevel);
  // Guardrailed turbo forces ACP into explicit `default` mode (disabling built-in `auto` mode)
  // so 100% of tool actions route through Hub's deterministic 4-gate policy engine.
  if (norm === 'turbo' || norm === 'readonly' || norm === 'ask' || norm === 'full-auto') return 'default';
  if (norm === 'auto' || norm === 'accept-edits' || norm === 'plan' || norm === 'default') {
    return norm;
  }
  return '';
}

function buildModelConfigOptions(targetModel) {
  const raw = String(targetModel || '').trim().toLowerCase();
  if (!raw) return [];
  const effortMatch = raw.match(/^(.+?)-(low|medium|high|xhigh|max)$/);
  if (effortMatch) {
    return [
      { configId: 'model', value: effortMatch[1] },
      { configId: 'thought_level', value: effortMatch[2] }
    ];
  }
  return [{ configId: 'model', value: raw }];
}

module.exports = {
  findAgyBinary,
  parseRelativeResetWaitMs,
  normalizeApprovalLevel,
  resolveApprovalMode,
  buildModelConfigOptions,
  dialect: {
    resumePreference: 'resume',
    supportsImagePrompt: true,
    normalizeToolUpdate,
    classifyServerRequest,
    parseQuotaNotice,
    classifyError,
    resolveApprovalMode,
    buildModelConfigOptions,
    sessionLost: err => /session not found|unknown session/i.test(String(err?.message || ''))
  }
};
