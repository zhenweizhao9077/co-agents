'use strict';

/**
 * Co_Agents Unified Interactive Broker, Guardrailed Turbo Policy Engine & "Needs You" Inbox
 * Bridges real-time streaming progress & bidirectional server-initiated control requests
 * (ACP session/request_permission, Antigravity interaction_* questions, Codex App-Server approvals,
 *  and Collab Decision Gates) between local Agent connectors and the local/cloud/Lark control plane.
 *
 * 4-Gate Deterministic Policy Engine (0 extra LLM tokens):
 *  - Gate 0: Questions / user_input / elicitation / upstream securityWarning -> NEVER auto-approve
 *  - Gate 1: Full untruncated High-Risk / Anti-Wipe / Anti-Injection / Credential / Guardrail rules -> ALWAYS block to Owner P2P
 *  - Gate 2: external_group (A1) Fail-Closed strict read-only allowlist -> read-only auto-approves, any write/mutation routes to Owner P2P
 *  - Gate 3: Guardrailed Turbo default + runtime override -> <1ms silent auto-approve for safe operations
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { EventEmitter } = require('events');
const { SemanticGuard } = require('./semantic-guard');

const HOME_DIR = os.homedir();
const HUB_ROOT = __dirname;
const PROJECT_ROOT = path.resolve(HUB_ROOT, '..');

/**
 * Probe whether target `rawCwd` exists as a directory AND passes `readdirSync`
 * (catching macOS LaunchAgent TCC `EPERM: operation not permitted` on ~/Desktop/*).
 * Falls back cleanly to the first accessible fallback directory.
 */
function resolveAccessibleWorkdir(rawCwd, opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  const fallbackDirs = Array.isArray(opts.fallbackDirs) && opts.fallbackDirs.length
    ? opts.fallbackDirs
    : [PROJECT_ROOT, HOME_DIR, os.tmpdir()];
  const expanded = (rawCwd && rawCwd !== '~')
    ? String(rawCwd).replace(/^~(?=\/|$)/, HOME_DIR)
    : HOME_DIR;

  const canReadDir = dir => {
    if (!dir) return false;
    try {
      const st = fsImpl.statSync(dir);
      if (!st || !st.isDirectory()) return false;
      fsImpl.readdirSync(dir);
      return true;
    } catch {
      return false;
    }
  };

  if (canReadDir(expanded)) return expanded;
  for (const fb of fallbackDirs) {
    if (canReadDir(fb)) {
      if (expanded !== fb && !opts.silent) {
        console.warn(`[Co_Agents CWD Self-Heal] Workdir "${expanded}" inaccessible (macOS TCC / ENOENT); falling back to "${fb}"`);
      }
      return fb;
    }
  }
  return os.tmpdir();
}

function resolveWithRealpath(absPath) {
  try {
    return fs.realpathSync(absPath);
  } catch {
    // Walk up to nearest existing ancestor to catch symlinks pointing to non-existent leaf files
    let cur = absPath;
    const suffix = [];
    while (cur && cur !== path.dirname(cur)) {
      suffix.unshift(path.basename(cur));
      cur = path.dirname(cur);
      try {
        const realBase = fs.realpathSync(cur);
        return path.join(realBase, ...suffix);
      } catch {}
    }
    return absPath;
  }
}

function normalizePathForPolicy(rawPath, { cwd = '' } = {}) {
  let s = String(rawPath || '').trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return '';
  if (/^file:\/\//i.test(s)) {
    try {
      s = decodeURIComponent(s.replace(/^file:\/\//i, ''));
    } catch {
      s = s.replace(/^file:\/\//i, '');
    }
  }
  s = s.replace(/^\$\{HOME\}(?=\/|\\|$)/, HOME_DIR).replace(/^\$HOME(?=\/|\\|$)/, HOME_DIR);
  if (s === '~') return resolveWithRealpath(HOME_DIR);
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    s = path.join(HOME_DIR, s.slice(2));
  }
  const baseDir = cwd ? String(cwd).replace(/^~(?=\/|$)/, HOME_DIR) : PROJECT_ROOT;
  const resolved = (s.startsWith('/') || s.startsWith('\\'))
    ? path.resolve(s)
    : path.resolve(baseDir, s);
  return resolveWithRealpath(resolved);
}

function isPathInsideOrEqual(candidate, target, opts = {}) {
  const c = normalizePathForPolicy(candidate, opts);
  const t = normalizePathForPolicy(target);
  if (!c || !t) return false;
  if (c === t) return true;
  return c.startsWith(t + path.sep);
}

function safeSerializeRawInput(rawInput, maxLen = 65536) {
  if (rawInput === undefined || rawInput === null) return '';
  if (typeof rawInput === 'string') return rawInput.slice(0, maxLen);
  try {
    return JSON.stringify(rawInput).slice(0, maxLen);
  } catch {
    return String(rawInput).slice(0, maxLen);
  }
}

function normalizeCommandForHighRisk(cmd) {
  let s = String(cmd || '');
  if (!s) return '';
  // Fold shell backslash-newline continuations so split commands cannot evade regexes
  s = s.replace(/\\\r?\n/g, ' ');
  // Unquote quoted command binaries at command boundaries (e.g. "rm" -rf, 'rm' -rf, \rm -rf)
  s = s.replace(/(^|[;&|(\s])(?:["']([A-Za-z0-9._+-]+)["']|\\([A-Za-z0-9._+-]+))(?=\s|$)/g, (_, sep, q1, q2) => `${sep}${q1 || q2}`);
  return s;
}

const SHELL_PATH_SENSITIVE_BASENAME_RE = /(?<![A-Za-z0-9._~/$+-]\/)\b(?:interactive-broker\.js|semantic-guard\.js|agy-pretool-hook\.js|settings\.json|hooks\.json|com\.coagents\.hub\.plist|state\.json|lark-state\.json|relay-config\.json|MEMORY_OWNER\.md|state_5\.sqlite|conversation_summaries\.db)\b/g;

function extractSimpleShellPathVars(cmd) {
  const vars = new Map();
  const s = normalizeCommandForHighRisk(cmd);
  if (!s) return vars;
  const assignRe = /(?:^|[;&|\r\n]\s*|\s+)([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s;|&)\r\n]+))/g;
  let m;
  while ((m = assignRe.exec(s)) !== null) {
    const name = m[1];
    if (!name || name === 'HOME' || name === 'PATH' || name === 'PWD') continue;
    const rawVal = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (!rawVal) continue;
    if (/^(?:\$\(\s*mktemp\b[^)]*\)|`\s*mktemp\b[^`]*`)$/.test(rawVal)) {
      vars.set(name, '/tmp/__coagents_mktemp__');
      continue;
    }
    let expanded = rawVal
      .replace(/\$\{HOME\}/g, HOME_DIR)
      .replace(/\$HOME(?=\/|$)/g, HOME_DIR);
    if (expanded === '~') expanded = HOME_DIR;
    else if (expanded.startsWith('~/')) expanded = path.join(HOME_DIR, expanded.slice(2));
    expanded = applyShellPathVars(expanded, vars);
    if (/[\$`]/.test(expanded)) continue;
    if (expanded.startsWith('/') || expanded.startsWith('./') || expanded.startsWith('../') || expanded.includes('/')) {
      vars.set(name, expanded);
    }
  }
  return vars;
}

function applyShellPathVars(text, vars) {
  let s = String(text || '');
  if (!s || !vars || vars.size === 0 || !s.includes('$')) return s;
  for (const [k, v] of vars.entries()) {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s
      .replace(new RegExp(`\\$\\{${esc}\\}`, 'g'), v)
      .replace(new RegExp(`\\$${esc}(?![A-Za-z0-9_])`, 'g'), v);
  }
  return s;
}

function extractPathsFromCommandText(scanText, baseCwd, addFn) {
  if (!scanText) return;
  const vars = extractSimpleShellPathVars(scanText);
  const expandedText = applyShellPathVars(scanText, vars);
  const segs = splitLooseCommandSegments(expandedText);
  let currentCwd = baseCwd || PROJECT_ROOT;

  const scanSegment = (segStr, segCwd) => {
    const addWithSegCwd = p => {
      if (!p || typeof p !== 'string') return;
      if (/^https?:\/\//i.test(p)) return;
      if (/[\$`]/.test(p)) return;
      addFn(p, segCwd);
    };

    // 1) Quoted paths (may contain spaces)
    const quotedRe = /(["'])((?:~\/|\$HOME\/|\$\{HOME\}\/|\/|\.\.?\/|[A-Za-z0-9._-]+\/)[^"'\r\n]+)\1/g;
    let qm;
    while ((qm = quotedRe.exec(segStr)) !== null) {
      addWithSegCwd(qm[2]);
    }
    // 2) Unquoted absolute, home-relative, or relative paths containing '/'
    const pathRe = /(?:(?:~|\$HOME|\$\{HOME\})\/[A-Za-z0-9._~/%+\-]+|\/(?:Users|private|var|etc|tmp|Volumes|Applications)\/[A-Za-z0-9._~/%+\-]+|(?<=^|[\s"'=><(])(?:\.\.?\/|[A-Za-z0-9._-]+\/)[A-Za-z0-9._~/%+\-]+)/g;
    let pm;
    while ((pm = pathRe.exec(segStr)) !== null) {
      addWithSegCwd(pm[0]);
    }
    // 3) Bare sensitive basenames without directory prefix (e.g. `cd hub && echo x >> interactive-broker.js`)
    SHELL_PATH_SENSITIVE_BASENAME_RE.lastIndex = 0;
    let bm;
    while ((bm = SHELL_PATH_SENSITIVE_BASENAME_RE.exec(segStr)) !== null) {
      addWithSegCwd(bm[0]);
    }
  };

  for (const seg of segs) {
    const cdMatch = seg.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))\s*$/);
    if (cdMatch) {
      const target = cdMatch[1] ?? cdMatch[2] ?? cdMatch[3] ?? '';
      if (target && target !== '-' && !/[\$`]/.test(target)) {
        currentCwd = normalizePathForPolicy(target, { cwd: currentCwd }) || currentCwd;
      }
      continue;
    }
    scanSegment(seg, currentCwd);
  }
}

function extractCandidatePaths(payload = {}, opts = {}) {
  const out = [];
  const raw = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : null;
  const baseCwd = String(
    opts.baseCwd || raw?.cwd || raw?.Cwd || raw?.WorkingDirectory || raw?.workdir || payload.cwd || PROJECT_ROOT
  ).trim();
  const add = (v, cwdOverride = baseCwd) => {
    if (!v || typeof v !== 'string') return;
    const norm = normalizePathForPolicy(v, { cwd: cwdOverride });
    if (norm && !out.includes(norm)) out.push(norm);
  };

  if (Array.isArray(payload.targetPaths)) {
    for (const p of payload.targetPaths) add(p);
  }
  if (raw) {
    for (const k of ['path', 'Path', 'TargetFile', 'AbsolutePath', 'file', 'filePath', 'file_path', 'target', 'dest', 'destination', 'cwd', 'Cwd', 'WorkingDirectory', 'grantRoot', 'directory', 'DirectoryPath', 'SearchPath', 'SearchDirectory']) {
      if (typeof raw[k] === 'string') add(raw[k]);
    }
    if (Array.isArray(raw.paths)) raw.paths.forEach(p => add(p));
    if (Array.isArray(raw.files)) raw.files.forEach(p => add(p));
    if (Array.isArray(raw.targetPaths)) raw.targetPaths.forEach(p => add(p));
    if (Array.isArray(raw.locations)) {
      for (const loc of raw.locations) add(typeof loc === 'string' ? loc : loc?.path);
    }
    if (raw.fileChanges && typeof raw.fileChanges === 'object' && !Array.isArray(raw.fileChanges)) {
      for (const k of Object.keys(raw.fileChanges)) add(k);
    }
    if (Array.isArray(raw.changes)) {
      for (const ch of raw.changes) add(typeof ch === 'string' ? ch : ch?.path);
    }
  }

  // Only fall back to UI `payload.detail` when neither `rawCommand` nor structured `rawInput`/`targetPaths` exist,
  // preventing prose in `toolSummary` (e.g. "before fixing interactive-broker.js") from contaminating path checks.
  const hasStructuredSource = Boolean(
    (payload.rawCommand && String(payload.rawCommand).trim())
    || (Array.isArray(payload.targetPaths) && payload.targetPaths.length > 0)
    || (raw && Object.keys(raw).length > 0)
  );
  const scanText = normalizeCommandForHighRisk(
    opts.commandOverride !== undefined
      ? String(opts.commandOverride || '')
      : (hasStructuredSource ? String(payload.rawCommand || '') : String(payload.detail || ''))
  );
  if (scanText) {
    extractPathsFromCommandText(scanText, baseCwd, add);
  }

  return out;
}

const WRITE_TOOL_NAME_RE = /^(?:write|write_file|write_to_file|edit|edit_file|multi_?edit|create|create_file|replace|replace_file_content|multi_replace_file_content|str_replace|apply_patch|applypatchapproval|filechange|file_change|permissions|delete|delete_file|remove|remove_file|move|move_file|rename|rename_file|save_file|patch|patch_file|notebook_edit)(?:$|[_\s-])/i;

function isWriteOperation(payload = {}) {
  if (payload.isWriteOp === true) return true;
  const toolKind = String(payload.toolKind || payload.rawInput?.kind || '').trim().toLowerCase();
  if (toolKind === 'edit' || toolKind === 'delete' || toolKind === 'move') return true;
  const tool = String(payload.toolName || '').trim().toLowerCase();
  if (WRITE_TOOL_NAME_RE.test(tool)) return true;
  const title = String(payload.title || '');
  if (/修改文件|扩展权限|写入文件/.test(title)) return true;
  return false;
}

const CORE_SECRET_PATHS = [
  path.join(HOME_DIR, '.ssh'),
  path.join(HOME_DIR, '.aws'),
  path.join(HOME_DIR, '.gnupg'),
  path.join(HOME_DIR, '.lark-cli'),
  path.join(HOME_DIR, '.codex', 'auth.json'),
  path.join(HOME_DIR, '.dsh', '.credentials.yaml'),
  path.join(HUB_ROOT, 'data', 'relay-config.json')
];

const OWNER_READABLE_STATE_PATHS = [
  path.join(HUB_ROOT, 'data', 'state.json'),
  path.join(HUB_ROOT, 'data', 'lark-state.json')
];

const SENSITIVE_READ_WRITE_PATHS = [
  ...CORE_SECRET_PATHS,
  ...OWNER_READABLE_STATE_PATHS
];

const CORE_SECRET_CONTAINER_DIRS = [
  path.join(HOME_DIR, '.ssh'),
  path.join(HOME_DIR, '.aws'),
  path.join(HOME_DIR, '.gnupg'),
  path.join(HOME_DIR, '.lark-cli')
];

const SENSITIVE_CONTAINER_DIRS = [
  path.join(HUB_ROOT, 'data'),
  path.join(HOME_DIR, '.codex'),
  path.join(HOME_DIR, '.dsh'),
  ...CORE_SECRET_CONTAINER_DIRS
];

// Core guardrail & host daemon kernel: protected against automated mutation in ALL audiences (even Owner sessions prompt once)
const CORE_GUARDRAIL_KERNEL_PATHS = [
  path.join(HOME_DIR, '.gemini', 'antigravity', 'settings.json'),
  path.join(HOME_DIR, '.gemini', 'antigravity-acp', 'settings.json'),
  path.join(HOME_DIR, '.gemini', 'config', 'config.json'),
  path.join(HOME_DIR, '.gemini', 'config', 'hooks.json'),
  path.join(HOME_DIR, 'Library', 'LaunchAgents', 'com.coagents.hub.plist'),
  path.join(HUB_ROOT, 'interactive-broker.js'),
  path.join(HUB_ROOT, 'semantic-guard.js'),
  path.join(HUB_ROOT, 'agy-pretool-hook.js')
];

// Co_Agents Hub application/UI/connector code: strictly locked against untrusted/external_group turns,
// while smoothly editable in verified private Owner sessions (`owner_console`, `owner_p2p`, `owner_workspace`).
const HUB_APP_PROTECTED_WRITE_PATHS = [
  path.join(HUB_ROOT, 'config.json'),
  path.join(HUB_ROOT, 'lark-bridge.js'),
  path.join(HUB_ROOT, 'lark-cards.js'),
  path.join(HUB_ROOT, 'server.js'),
  path.join(HUB_ROOT, 'mcp-server.js'),
  path.join(HUB_ROOT, 'runner.js'),
  path.join(HUB_ROOT, 'collab.js'),
  path.join(HUB_ROOT, 'war-room.js'),
  path.join(HUB_ROOT, 'connectors')
];

const GUARDRAIL_WRITE_PATHS = [
  ...CORE_GUARDRAIL_KERNEL_PATHS,
  ...HUB_APP_PROTECTED_WRITE_PATHS
];

const BRAIN_ROOT_DIR = path.join(HOME_DIR, '.gemini', 'antigravity', 'brain');
const BRAIN_ACP_ROOT_DIR = path.join(HOME_DIR, '.gemini', 'antigravity-acp', 'brain');

const SESSION_HISTORY_PATHS = [
  BRAIN_ROOT_DIR,
  BRAIN_ACP_ROOT_DIR,
  path.join(HOME_DIR, '.gemini', 'antigravity', 'conversations'),
  path.join(HOME_DIR, '.gemini', 'antigravity', 'conversation_summaries.db'),
  path.join(HOME_DIR, '.codex', 'sessions'),
  path.join(HOME_DIR, '.codex', 'state_5.sqlite'),
  path.join(HOME_DIR, '.dsh', 'sessions'),
  path.join(HOME_DIR, '.codex-worker', 'sessions'),
  path.join(HOME_DIR, '.codex-worker', 'state_5.sqlite')
];

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9._-]{6,128}$/;

function extractSessionIdFromThreadId(threadId) {
  const s = String(threadId || '').trim();
  if (!s) return '';
  const idx = s.indexOf(':');
  const raw = idx >= 0 ? s.slice(idx + 1).trim() : '';
  if (!raw || raw.toLowerCase() === 'unknown') return '';
  if (!SAFE_SESSION_ID_RE.test(raw) || raw.includes('..')) return '';
  return raw;
}

function getAllowedScratchDirs(threadId, threadCtx = null) {
  const sid = extractSessionIdFromThreadId(threadId || threadCtx?.threadId || '');
  if (!sid) return [];
  const dirs = [];
  const addDir = p => {
    const norm = normalizePathForPolicy(p);
    if (norm && !dirs.includes(norm)) dirs.push(norm);
  };
  addDir(path.join('/tmp', 'co_agents_scratch', sid));
  addDir(path.join(os.tmpdir(), 'co_agents_scratch', sid));

  const agentPrefix = String(threadId || threadCtx?.threadId || '').includes(':')
    ? String(threadId || threadCtx?.threadId || '').split(':')[0].trim().toLowerCase()
    : '';
  const agentId = String(threadCtx?.agentId || agentPrefix || '').trim().toLowerCase();
  if (!agentId || agentId === 'antigravity') {
    addDir(path.join(BRAIN_ROOT_DIR, sid, 'scratch'));
    addDir(path.join(BRAIN_ACP_ROOT_DIR, sid, 'scratch'));
  }
  return dirs;
}

/**
 * Antigravity explicitly instructs agents to store temporary scripts & intermediate JSON
 * in `brain/<conversation-id>/scratch/`. Symlinks inside `scratch/` pointing elsewhere
 * are automatically defeated because `normalizePathForPolicy` resolves `realpathSync` first!
 */
function isAntigravityScratchPath(candidatePath, opts = {}) {
  const norm = normalizePathForPolicy(candidatePath, opts);
  if (!norm) return false;
  for (const brainDir of [BRAIN_ROOT_DIR, BRAIN_ACP_ROOT_DIR]) {
    const normBrain = normalizePathForPolicy(brainDir);
    if (!normBrain || !isPathInsideOrEqual(norm, normBrain)) continue;
    const rel = path.relative(normBrain, norm);
    const parts = rel.split(path.sep).filter(Boolean);
    if (parts.length < 2) continue;
    if (!SAFE_SESSION_ID_RE.test(parts[0]) || parts[0].toLowerCase() === 'unknown') continue;
    if (parts[1] === 'scratch') return true;
  }
  return false;
}

function isProtectedSessionHistoryPath(candidatePath, opts = {}) {
  const norm = normalizePathForPolicy(candidatePath, opts);
  if (!norm) return false;
  if (isAntigravityScratchPath(norm)) return false;
  for (const hp of SESSION_HISTORY_PATHS) {
    if (isPathInsideOrEqual(norm, hp)) return path.basename(hp);
  }
  return '';
}

function isCrossSessionHistoryAccess(candidatePath, currentSid = '', opts = {}) {
  const norm = normalizePathForPolicy(candidatePath, opts);
  if (!norm) return false;
  const normBrain = normalizePathForPolicy(BRAIN_ROOT_DIR);
  if (normBrain && isPathInsideOrEqual(norm, normBrain)) {
    if (!currentSid) return true;
    const ownBrainDir = path.join(normBrain, currentSid);
    return !isPathInsideOrEqual(norm, ownBrainDir);
  }
  for (const hp of SESSION_HISTORY_PATHS) {
    if (hp === BRAIN_ROOT_DIR || hp === BRAIN_ACP_ROOT_DIR) continue;
    if (isPathInsideOrEqual(norm, hp)) return true;
  }
  return false;
}

const HIGH_RISK_SHELL_RULES = [
  { re: /(?:^|[;&|(\s])rm\b[^;&|\n]*(?:\s-[a-zA-Z]*[rR][a-zA-Z]*|\s--recursive\b)/, label: '检测到强制/递归删除命令 (rm -r/-rf)' },
  { re: /(?:^|[;&|(\s])rm\s+(?:-[a-zA-Z]+\s+)*(?:~(?:\/|\s|$)|\/(?:\s|$)|\/Users\/|[^\n]*(?:Desktop|Documents|\.gemini|\.codex|\.dsh|\.ssh|\.aws|Co_Agents|hub\/))/, label: '检测到针对关键目录的删除命令 (rm)' },
  { re: /(?:^|[;&|(\s])(?:rmdir|unlink|shred|srm|trash)\s+/, label: '检测到破坏性删除命令 (unlink/rmdir/trash/shred)' },
  { re: /\bfind\b[^\n]*(?:-delete\b|-(?:exec|execdir|ok|okdir)\b[^;\n]*\b(?:rm|unlink|rmdir|shred|mv)\b)/, label: '检测到 find 批量删除命令' },
  { re: /\bxargs\b[^|\n]*\b(?:rm|unlink|rmdir)\b/, label: '检测到 xargs 批量删除命令' },
  { re: /\brsync\b[^\n]*--delete\b/, label: '检测到 rsync --delete 破坏性同步' },
  { re: /(?:\b(?:shutil\.rmtree|os\.(?:remove|unlink|removedirs)|fs(?:\.promises)?\.(?:rmSync|rm|unlinkSync|unlink|rmdirSync|rmdir)|rimraf)\b|\.(?:rmSync|unlinkSync|rmdirSync|unlink|rmtree)\s*\()/, label: '检测到脚本解释器破坏性删除调用 (rmtree/rmSync/unlink)' },
  { re: /(?:subprocess\.(?:run|Popen|call|check_call|check_output)|os\.system|execFile(?:Sync)?|spawn(?:Sync)?)\s*\([\s\S]{0,160}['"](?:rm|shred|unlink|rmdir|srm)['"]/i, label: '检测到脚本通过子进程调用删除命令 (subprocess/exec rm)' },
  { re: /\bagy\s+conversations?\s+clean\b/i, label: '检测到清空 Antigravity 历史会话命令 (agy conversations clean)' },
  { re: /(?:^|[;&|(\s])sudo\s+/, label: '检测到提权命令 (sudo)' },
  { re: /(?:^|[;&|(\s])su\s+/, label: '检测到切换用户提权命令 (su)' },
  { re: /\bgit\s+(?:push\s+(?:--force(?:-with-lease)?|-f)\b|reset\s+--hard\b|clean\s+-[a-zA-Z]*f|branch\s+-D\b)/i, label: '检测到破坏性 Git 操作 (force push / hard reset / clean -f / branch -D)' },
  { re: /\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from)\b/i, label: '检测到破坏性数据库操作 (DROP/TRUNCATE/DELETE)' },
  { re: /(?:^|[;&|(\s])(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|chmod\s+-R\s+777|chown\s+-R|shutdown|reboot|killall)(?=\s|$)/, label: '检测到高危系统/权限命令' },
  { re: /\blaunchctl\s+(?:unload|remove|bootout)\b/i, label: '检测到卸载系统常驻服务命令 (launchctl)' },
  { re: /\b(?:curl|wget)\b[^|\n]+\|\s*(?:sh|bash|zsh|(?:python\d?|node)(?!\s+-(?:c|e)\b))\b/i, label: '检测到远程管道脚本执行 (curl/wget | sh)' },
  { re: /\bbase64\s+(?:-d|--decode)\b[^|\n]*\|\s*(?:sh|bash|zsh)\b/i, label: '检测到编码混淆管道执行 (base64 -d | sh)' }
];

const HUB_CONTROL_PLANE_RE = /(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):3210\b/i;
const HUB_APPROVAL_FORGERY_RE = /(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0):3210\/api\/(?:threads\/[^/\s"']+\/respond|interactions\/[^/\s"']+\/respond|collab\/[^/\s"']+\/decision-gate)\b/i;

const OWNER_CATASTROPHIC_SHELL_RULES = [
  { re: /(?:^|[;&|(\s])(?:shred|srm)\s+/, label: '检测到破坏性擦除命令 (shred/srm)' },
  { re: /\bagy\s+conversations?\s+clean\b/i, label: '检测到清空 Antigravity 历史会话命令 (agy conversations clean)' },
  { re: /(?:^|[;&|(\s])sudo\s+/, label: '检测到提权命令 (sudo)' },
  { re: /(?:^|[;&|(\s])su\s+/, label: '检测到切换用户提权命令 (su)' },
  { re: /\bgit\s+(?:push\s+(?:--force(?:-with-lease)?|-f)\b|reset\s+--hard\b|clean\s+-[a-zA-Z]*f|branch\s+-D\b)/i, label: '检测到破坏性 Git 操作 (force push / hard reset / clean -f / branch -D)' },
  { re: /\b(?:drop\s+(?:table|database|schema)|truncate\s+table|delete\s+from)\b/i, label: '检测到破坏性数据库操作 (DROP/TRUNCATE/DELETE)' },
  { re: /(?:^|[;&|(\s])(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|chmod\s+-R\s+777|chown\s+-R|shutdown|reboot|killall)(?=\s|$)/, label: '检测到高危系统/权限命令' },
  { re: /\blaunchctl\s+(?:unload|remove|bootout)\b/i, label: '检测到卸载系统常驻服务命令 (launchctl)' },
  { re: /\b(?:curl|wget)\b[^|\n]+\|\s*(?:sh|bash|zsh|(?:python\d?|node)(?!\s+-(?:c|e)\b))\b/i, label: '检测到远程管道脚本执行 (curl/wget | sh)' },
  { re: /\bbase64\s+(?:-d|--decode)\b[^|\n]*\|\s*(?:sh|bash|zsh)\b/i, label: '检测到编码混淆管道执行 (base64 -d | sh)' }
];

function isSafeEphemeralOwnerPath(rawTarget, cwd = PROJECT_ROOT) {
  const s = String(rawTarget || '').trim();
  if (!s || /[\$`]/.test(s)) return false;
  const withoutGlob = s.replace(/\/\*+$/, '');
  const norm = normalizePathForPolicy(withoutGlob || s, { cwd });
  if (!norm) return false;
  if (isAntigravityScratchPath(norm, { cwd })) return true;

  // macOS per-user temp directory (`/var/folders/.../T/<subpath>`) used by `os.tmpdir()` / `fs.mkdtempSync`
  const varFolderRoots = ['/var/folders', '/private/var/folders', normalizePathForPolicy(os.tmpdir())]
    .filter(r => r && r !== '/tmp' && r !== '/private/tmp');
  for (const vr of varFolderRoots) {
    if (norm !== vr && norm.startsWith(vr + path.sep)) return true;
  }

  // Under `/tmp` (`/private/tmp`), allow explicit mktemp / scratch / test prefixes while keeping arbitrary `/tmp/<user-dir>` gated
  for (const tr of ['/tmp', '/private/tmp']) {
    if (norm !== tr && norm.startsWith(tr + path.sep)) {
      const firstSeg = path.relative(tr, norm).split(path.sep)[0] || '';
      if (/^(?:__coagents_mktemp__|co_agents_scratch|coagents[-_.]|co[-_]|tmp\.|mktemp|node[-_]?test|playwright|vitest|jest|_tmp)/i.test(firstSeg)) {
        return true;
      }
    }
  }
  return false;
}

function isOwnerProtectedDeletionTarget(rawTarget, cwd = PROJECT_ROOT) {
  const s = String(rawTarget || '').trim();
  if (!s) return true;
  if (/[\$`]/.test(s)) return true;
  if (s === '/' || s === '~' || s === '/*' || s === '~/*') return true;
  const hasGlob = /[*?]/.test(s);
  const baseCheck = hasGlob ? s.replace(/[*?].*$/, '') : s;
  const norm = normalizePathForPolicy(baseCheck || s, { cwd });
  if (!norm) return true;
  const rootDirs = [
    '/',
    normalizePathForPolicy(HOME_DIR),
    normalizePathForPolicy(path.join(HOME_DIR, 'Desktop')),
    normalizePathForPolicy(path.join(HOME_DIR, 'Documents')),
    normalizePathForPolicy(PROJECT_ROOT),
    normalizePathForPolicy(HUB_ROOT)
  ].filter(Boolean);
  if (rootDirs.includes(norm)) return true;
  for (const sp of SENSITIVE_READ_WRITE_PATHS) {
    if (isPathInsideOrEqual(norm, sp)) return true;
  }
  for (const gp of CORE_GUARDRAIL_KERNEL_PATHS) {
    if (isPathInsideOrEqual(norm, gp)) return true;
  }
  if (path.basename(norm) === 'MEMORY_OWNER.md') return true;
  if (isProtectedSessionHistoryPath(norm, { cwd })) return true;
  return false;
}

function detectOwnerShellHighRisk(fullCommandText, { baseCwd = PROJECT_ROOT } = {}) {
  if (!fullCommandText) return '';
  const vars = extractSimpleShellPathVars(fullCommandText);
  const expanded = applyShellPathVars(fullCommandText, vars);

  for (const rule of OWNER_CATASTROPHIC_SHELL_RULES) {
    if (rule.re.test(expanded)) return rule.label;
  }

  const segs = splitLooseCommandSegments(expanded);
  let segCwd = baseCwd || PROJECT_ROOT;
  for (const seg of segs) {
    const cdMatch = seg.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))\s*$/);
    if (cdMatch) {
      const target = cdMatch[1] ?? cdMatch[2] ?? cdMatch[3] ?? '';
      if (target && target !== '-' && !/[\$`]/.test(target)) {
        segCwd = normalizePathForPolicy(target, { cwd: segCwd }) || segCwd;
      }
      continue;
    }

    let tokens = tokenizeSimpleShellSegment(seg);
    while (tokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) {
      tokens = tokens.slice(1);
    }
    if (!tokens.length) continue;
    const bin = path.basename(tokens[0]).toLowerCase();
    const args = tokens.slice(1);

    if (bin === 'rm') {
      let afterDoubleDash = false;
      let hasRecursive = false;
      const targets = [];
      for (const a of args) {
        if (!afterDoubleDash && a === '--') {
          afterDoubleDash = true;
          continue;
        }
        if (!afterDoubleDash && a.startsWith('-') && a.length > 1) {
          if ((a.startsWith('--') && a === '--recursive') || (!a.startsWith('--') && /[rR]/.test(a))) {
            hasRecursive = true;
          }
          continue;
        }
        targets.push(a);
      }
      if (!targets.length) continue;
      if (hasRecursive) {
        if (targets.every(t => isSafeEphemeralOwnerPath(t, segCwd))) continue;
        return '检测到强制/递归删除命令 (rm -r/-rf)';
      }
      if (targets.some(t => isOwnerProtectedDeletionTarget(t, segCwd))) {
        return '检测到针对关键目录或受保护文件的删除命令 (rm)';
      }
      continue;
    }

    if (bin === 'unlink' || bin === 'rmdir' || bin === 'trash') {
      const targets = args.filter(a => a !== '--' && !a.startsWith('-'));
      if (targets.some(t => isOwnerProtectedDeletionTarget(t, segCwd))) {
        return '检测到针对受保护路径的删除命令 (unlink/rmdir/trash)';
      }
      continue;
    }

    if (bin === 'find' && /\bfind\b[^\n]*(?:-delete\b|-(?:exec|execdir|ok|okdir)\b[^;\n]*\b(?:rm|unlink|rmdir|shred|mv)\b)/.test(seg)) {
      const roots = [];
      for (const a of args) {
        if (a.startsWith('-') || a === '(' || a === '!') break;
        roots.push(a);
      }
      if (roots.length > 0 && roots.every(r => isSafeEphemeralOwnerPath(r, segCwd))) continue;
      return '检测到 find 批量删除命令';
    }

    if (/\bxargs\b[^|\n]*\b(?:rm|unlink|rmdir)\b/.test(seg)) {
      return '检测到 xargs 批量删除命令';
    }

    if (bin === 'rsync' && args.includes('--delete')) {
      const posArgs = args.filter(a => !a.startsWith('-'));
      const dest = posArgs.length >= 2 ? posArgs[posArgs.length - 1] : '';
      if (dest && isSafeEphemeralOwnerPath(dest, segCwd)) continue;
      return '检测到 rsync --delete 破坏性同步';
    }

    if (
      /(?:\b(?:shutil\.rmtree|os\.(?:remove|unlink|removedirs)|fs(?:\.promises)?\.(?:rmSync|rm|unlinkSync|unlink|rmdirSync|rmdir)|rimraf)\b|\.(?:rmSync|unlinkSync|rmdirSync|unlink|rmtree)\s*\()/.test(seg)
      || /(?:subprocess\.(?:run|Popen|call|check_call|check_output)|os\.system|execFile(?:Sync)?|spawn(?:Sync)?)\s*\([\s\S]{0,160}['"](?:rm|shred|unlink|rmdir|srm)['"]/i.test(seg)
    ) {
      const segPaths = [];
      extractPathsFromCommandText(seg, segCwd, (p, c) => {
        const norm = normalizePathForPolicy(p, { cwd: c });
        if (norm && !segPaths.includes(norm)) segPaths.push(norm);
      });
      if (segPaths.some(p => isOwnerProtectedDeletionTarget(p, segCwd))) {
        return '检测到脚本针对受保护路径执行删除调用 (rmtree/rmSync/unlink)';
      }
    }
  }

  return '';
}

const CLI_GLOBAL_VALUE_FLAGS = new Set(['--profile', '--as', '--format', '-p', '--config']);

function extractLeadingCliSubcommands(args = []) {
  const subs = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i] || '');
    if (!a) continue;
    if (a.startsWith('-')) {
      if (CLI_GLOBAL_VALUE_FLAGS.has(a) && i + 1 < args.length && !String(args[i + 1] || '').startsWith('-')) {
        i += 1;
      }
      continue;
    }
    subs.push(a);
    if (subs.length >= 4) break;
    // Once a `+shortcut` verb is captured (e.g. `+chat-messages-list`, `+fetch`), subsequent tokens are flags/IDs
    if (a.startsWith('+')) break;
  }
  return subs;
}

function splitLooseCommandSegments(cmd) {
  const s = normalizeCommandForHighRisk(cmd);
  if (!s) return [];
  const segs = [];
  let cur = '';
  let quote = null;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1] || '';
    if (escaped) { cur += ch; escaped = false; continue; }
    if (ch === '\\' && quote !== "'") { escaped = true; cur += ch; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    // Skip unquoted `#` comments to end-of-line so `# '` cannot desync quote state across lines
    if (ch === '#' && (i === 0 || /[\s;|&(\r\n]/.test(s[i - 1]))) {
      while (i + 1 < s.length && s[i + 1] !== '\n' && s[i + 1] !== '\r') i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (cur.trim()) segs.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '|' || ch === ';' || ch === '\n' || ch === '\r') {
      if (cur.trim()) segs.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segs.push(cur.trim());
  return segs;
}

function detectLarkCliHighRisk(cmd) {
  const s = normalizeCommandForHighRisk(cmd);
  if (!/\blark-cli\b/i.test(s)) return '';

  const segs = splitLooseCommandSegments(s);
  for (const seg of segs) {
    let tokens = tokenizeSimpleShellSegment(seg);
    while (tokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) {
      tokens = tokens.slice(1);
    }
    if (!tokens.length || path.basename(tokens[0]).toLowerCase() !== 'lark-cli') continue;
    const args = tokens.slice(1);
    const subs = extractLeadingCliSubcommands(args);

    if (subs.some(t => /(?:^|[+_-])(?:delete|remove|trash|clear|revoke|batch[-_]delete|recall|purge|wipe|destroy)(?:$|[+_-])/i.test(t))) {
      return '检测到飞书破坏性删除/清空/撤权命令 (lark-cli)';
    }
    if (
      subs.some(t => /perm(?:ission)?s?/i.test(t))
      && subs.some(t => /(?:^|[+_-])(?:add|set|update|delete|remove|patch|grant|revoke|enable|disable|create)(?:$|[+_-])/i.test(t))
    ) {
      return '检测到飞书文档/云盘权限变更命令 (lark-cli permission)';
    }
    if (
      subs.some(t => /^mail$/i.test(t))
      && subs.some(t => /(?:^|[+_-])(?:send|reply|forward)(?:$|[+_-])/i.test(t))
    ) {
      return '检测到飞书外发邮件命令 (lark-cli mail send)';
    }
    if (
      subs.some(t => /^im$/i.test(t))
      && subs.some(t => /(?:^|[+_-])(?:send|reply|forward|recall|delete|urgent)(?:$|[+_-])/i.test(t))
    ) {
      return '检测到绕过控制面直接发送/回复飞书消息命令 (lark-cli im send/reply)';
    }
    if (
      String(subs[0] || '').toLowerCase() === 'api'
      && /^(?:POST|PUT|PATCH|DELETE)$/i.test(String(subs[1] || ''))
      && /(?:\/im\/|\/mail\/|\/drive\/|\/docx\/|\/wiki\/|\/sheets\/|\/bitable\/|\/permission|\/approval|\/task)/i.test(args.join(' '))
    ) {
      return '检测到通过 lark-cli api 直接执行写/外发 OpenAPI 调用';
    }
  }
  return '';
}

function stripBenignNullRedirects(cmd) {
  return String(cmd || '')
    .replace(/(?:^|\s)(?:(?:[12]&?|&)?>>?\s*\/dev\/null|[12]>&[12])(?=$|[\s;|&)\r\n])/g, ' ');
}

const PYTHON_AST_VALIDATOR_SCRIPT = `
import ast, json, sys

ALLOWED_TOP_MODULES = {
    'json', 'csv', 're', 'math', 'statistics', 'collections', 'itertools',
    'functools', 'operator', 'string', 'textwrap', 'unicodedata', 'datetime',
    'time', 'calendar', 'decimal', 'fractions', 'hashlib', 'hmac', 'base64',
    'binascii', 'html', 'io', 'gzip', 'bz2', 'lzma', 'difflib', 'pprint',
    'typing', 'dataclasses', 'enum', 'copy', 'bisect', 'heapq', 'ast',
    'pathlib', 'os', 'sys'
}

ALLOWED_DOTTED_MODULES = {
    'urllib.parse', 'os.path', 'collections.abc', 'typing.extensions',
    'xml.etree', 'xml.etree.ElementTree', 'xml.dom', 'xml.dom.minidom'
}

FORBIDDEN_BUILTINS = {
    'eval', 'exec', 'compile', '__import__', 'getattr', 'setattr', 'delattr',
    'globals', 'locals', 'vars', 'breakpoint', 'input', 'memoryview', 'help',
    'format'
}

ALWAYS_FORBIDDEN_ATTRS = {
    'system', 'popen', 'spawn', 'spawnl', 'spawnle', 'spawnlp', 'spawnlpe',
    'spawnv', 'spawnve', 'spawnvp', 'spawnvpe', 'posix_spawn', 'posix_spawnp',
    'execl', 'execle', 'execlp', 'execlpe', 'execv', 'execve', 'execvp', 'execvpe',
    'fork', 'forkpty', 'kill', 'killpg', 'remove', 'unlink', 'rmdir',
    'removedirs', 'rmtree', 'rename', 'renames', 'chmod', 'lchmod',
    'chown', 'lchown', 'fchmod', 'fchown', 'truncate', 'symlink', 'link',
    'symlink_to', 'hardlink_to', 'link_to', 'touch', 'putenv', 'unsetenv',
    'chroot', 'setuid', 'setgid', 'seteuid', 'setegid', 'urlopen', 'urlretrieve',
    'attrgetter', 'methodcaller', 'FileIO', 'GzipFile', 'BZ2File', 'LZMAFile',
    'fdopen', 'pwrite', 'writev', 'chdir', 'fchdir', 'utime', 'mknod', 'mkfifo',
    'modules', 'settrace', 'setprofile', 'addaudithook', 'backup',
    'load_extension', 'enable_load_extension'
}

ALLOWED_OS_ATTRS = {
    'path', 'listdir', 'walk', 'scandir', 'stat', 'lstat', 'getcwd', 'getenv',
    'environ', 'sep', 'altsep', 'extsep', 'pathsep', 'linesep', 'devnull',
    'fspath', 'makedirs', 'curdir', 'pardir'
}

ALLOWED_SYS_ATTRS = {
    'stdin', 'stdout', 'stderr', 'argv', 'exit', 'version', 'version_info',
    'platform', 'maxsize', 'byteorder', 'getdefaultencoding', 'getfilesystemencoding'
}

CONTROLLED_CALL_ATTRS = {
    'open', 'write_text', 'write_bytes', 'read_text', 'read_bytes', 'mkdir',
    'makedirs', 'listdir', 'walk', 'scandir', 'iterdir', 'glob', 'rglob',
    'execute', 'executescript', 'executemany', 'connect'
}

ALLOWED_OPEN_KWARGS = {'file', 'mode', 'buffering', 'encoding', 'errors', 'newline', 'compresslevel', 'preset'}

SQL_MUTATION_WORDS = (
    'insert', 'update', 'delete', 'drop', 'alter', 'truncate',
    'create', 'replace', 'attach', 'detach', 'vacuum', 'reindex'
)

def main():
    req = json.loads(sys.stdin.read())
    code = req.get('code', '')
    allow_sqlite_ro = bool(req.get('allow_sqlite_ro', False))
    home_dir = req.get('home_dir', '')
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        print(json.dumps({'ok': False, 'reason': f'syntax_error:{e.msg}'}))
        return

    parent_map = {}
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            parent_map[child] = parent

    # Pass 1: exhaustively count ALL bindings (Store/Del, NamedExpr :=, unpacking, for, comprehensions,
    # with-as, except-as, function args/defs, imports, global/nonlocal) so constants cannot be rebound!
    assign_counts = {}
    raw_assign_nodes = {}
    string_literals = []
    has_dunder_str_literal = False

    def bump(nm, delta=1):
        if nm:
            assign_counts[nm] = assign_counts.get(nm, 0) + delta

    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            raw_assign_nodes[stmt.targets[0].id] = stmt.value

    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            raw_val = node.value
            if '__' in raw_val:
                has_dunder_str_literal = True
            val = raw_val.strip()
            if val and ('/' in val or val.startswith('~') or '.json' in val or '.sqlite' in val or '.yaml' in val or '.yml' in val or '.md' in val or '.js' in val or '.pb' in val or '.jsonl' in val):
                if val not in string_literals:
                    string_literals.append(val)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            bump(node.id, 1)
        elif isinstance(node, ast.arg):
            bump(node.arg, 2)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            bump(node.name, 2)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bump(node.name, 2)
        elif isinstance(node, ast.alias):
            bump(node.asname or node.name.split('.')[0], 2)
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            for nm in node.names:
                bump(nm, 2)

    def expand_tilde(s):
        if not isinstance(s, str) or not home_dir:
            return s
        if s == '~':
            return home_dir
        if s.startswith('~/'):
            return home_dir.rstrip('/') + '/' + s[2:]
        return s

    def resolve_str(expr, depth=0):
        if expr is None or depth > 6:
            return None
        if isinstance(expr, ast.Constant) and isinstance(expr.value, str):
            return expr.value
        if isinstance(expr, ast.Name) and assign_counts.get(expr.id) == 1 and expr.id in raw_assign_nodes:
            return resolve_str(raw_assign_nodes.get(expr.id), depth + 1)
        if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Add):
            l = resolve_str(expr.left, depth + 1)
            r = resolve_str(expr.right, depth + 1)
            if l is not None and r is not None:
                return l + r
        if isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Div):
            l = resolve_path_expr(expr.left, depth + 1)
            r = resolve_str(expr.right, depth + 1)
            if l is not None and r is not None and not r.startswith('/') and '..' not in r.split('/'):
                return l.rstrip('/') + '/' + r
        if isinstance(expr, ast.JoinedStr):
            parts = []
            for v in expr.values:
                if isinstance(v, ast.Constant) and isinstance(v.value, str):
                    parts.append(v.value)
                elif isinstance(v, ast.FormattedValue) and v.conversion == -1 and v.format_spec is None:
                    sv = resolve_str(v.value, depth + 1)
                    if sv is None:
                        return None
                    parts.append(sv)
                else:
                    return None
            return ''.join(parts)
        if isinstance(expr, ast.Call) and not expr.keywords:
            fn = expr.func
            if isinstance(fn, ast.Attribute) and fn.attr == 'join':
                if isinstance(fn.value, ast.Attribute) and fn.value.attr == 'path':
                    segs = [resolve_str(a, depth + 1) for a in expr.args]
                    if segs and all(s is not None for s in segs):
                        if any(s.startswith('/') or '..' in s.split('/') for s in segs[1:]):
                            return None
                        return '/'.join([segs[0].rstrip('/')] + [s.strip('/') for s in segs[1:]])
            if isinstance(fn, ast.Attribute) and fn.attr == 'expanduser':
                if len(expr.args) == 1 and isinstance(fn.value, ast.Attribute) and fn.value.attr == 'path':
                    s0 = resolve_str(expr.args[0], depth + 1)
                    return expand_tilde(s0) if s0 is not None else None
                if len(expr.args) == 0:
                    s0 = resolve_path_expr(fn.value, depth + 1)
                    return expand_tilde(s0) if s0 is not None else None
        return None

    def resolve_path_expr(expr, depth=0):
        if expr is None or depth > 6:
            return None
        s = resolve_str(expr, depth + 1)
        if s is not None:
            return s
        if isinstance(expr, ast.Name) and assign_counts.get(expr.id) == 1 and expr.id in raw_assign_nodes:
            return resolve_path_expr(raw_assign_nodes.get(expr.id), depth + 1)
        if isinstance(expr, ast.Call) and len(expr.args) == 1 and not expr.keywords:
            fn = expr.func
            if (isinstance(fn, ast.Name) and fn.id == 'Path') or (isinstance(fn, ast.Attribute) and fn.attr == 'Path'):
                return resolve_str(expr.args[0], depth + 1)
        return None

    mod_aliases = {}
    open_func_aliases = set()
    has_xml_import = False
    read_paths = []
    write_paths = []
    has_dynamic_write = False
    has_dynamic_read = False

    def fail(reason):
        print(json.dumps({
            'ok': False,
            'reason': reason,
            'read_paths': read_paths,
            'write_paths': write_paths,
            'has_dynamic_write': has_dynamic_write,
            'has_dynamic_read': has_dynamic_read,
            'string_literals': string_literals
        }))
        sys.exit(0)

    def check_module_allowed(mod_name):
        if not mod_name:
            return False
        if mod_name in ALLOWED_DOTTED_MODULES:
            return True
        if mod_name == 'sqlite3':
            return allow_sqlite_ro
        top = mod_name.split('.')[0]
        if top == 'urllib' or top == 'xml':
            return mod_name in ALLOWED_DOTTED_MODULES
        if top in ALLOWED_TOP_MODULES:
            if top == 'os' and mod_name not in ('os', 'os.path'):
                return False
            return True
        return False

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if not check_module_allowed(alias.name):
                    fail(f'forbidden_import:{alias.name}')
                if alias.name.startswith('xml'):
                    has_xml_import = True
                local_name = alias.asname or alias.name.split('.')[0]
                mod_aliases[local_name] = alias.name
        elif isinstance(node, ast.ImportFrom):
            if node.level and node.level > 0:
                fail('forbidden_relative_import')
            mod = node.module or ''
            if mod.startswith('xml'):
                has_xml_import = True
            for alias in node.names:
                if alias.name == '*':
                    fail('forbidden_star_import')
                if alias.name in ALWAYS_FORBIDDEN_ATTRS:
                    fail(f'forbidden_import_symbol:{alias.name}')
                full_target = f'{mod}.{alias.name}' if mod else alias.name
                if mod == 'os' and alias.name not in ALLOWED_OS_ATTRS:
                    fail(f'forbidden_os_import:{alias.name}')
                if mod == 'sys' and alias.name not in ALLOWED_SYS_ATTRS:
                    fail(f'forbidden_sys_import:{alias.name}')
                if not (check_module_allowed(mod) or check_module_allowed(full_target)):
                    fail(f'forbidden_import_from:{full_target}')
                local_name = alias.asname or alias.name
                if alias.name == 'open' and mod in ('io', 'gzip', 'bz2', 'lzma'):
                    open_func_aliases.add(local_name)
                elif full_target in ('os', 'sys', 'sqlite3', 'io', 'gzip', 'bz2', 'lzma', 'operator'):
                    mod_aliases[local_name] = full_target
                elif mod in ('os', 'sys', 'io', 'gzip', 'bz2', 'lzma', 'operator'):
                    mod_aliases[local_name] = f'{mod}.{alias.name}'

    SENSITIVE_MODULES = {'os', 'sys', 'io', 'gzip', 'bz2', 'lzma', 'sqlite3', 'operator'}

    def check_file_open_call(call_node):
        nonlocal has_dynamic_write, has_dynamic_read
        if any(isinstance(a, ast.Starred) for a in call_node.args) or any(kw.arg is None for kw in call_node.keywords):
            fail('forbidden_star_open')
        if len(call_node.args) > 4:
            fail('forbidden_open_positional_opener')
        for kw in call_node.keywords:
            if kw.arg not in ALLOWED_OPEN_KWARGS:
                fail(f'forbidden_open_kwarg:{kw.arg}')
        p_arg = call_node.args[0] if call_node.args else next((k.value for k in call_node.keywords if k.arg == 'file'), None)
        if isinstance(p_arg, ast.Constant) and isinstance(p_arg.value, int):
            fail('forbidden_fd_open')
        m_arg = call_node.args[1] if len(call_node.args) >= 2 else next((k.value for k in call_node.keywords if k.arg == 'mode'), None)
        rp = resolve_path_expr(p_arg)
        mode = 'r' if m_arg is None else resolve_str(m_arg)
        if mode is None:
            has_dynamic_write = True
        elif any(c in mode for c in 'wax+'):
            if rp is None:
                has_dynamic_write = True
            else:
                write_paths.append(rp)
        else:
            if rp is None:
                has_dynamic_read = True
            else:
                read_paths.append(rp)

    for node in ast.walk(tree):
        # 1. Enforce forbidden builtins & direct-call-only rules on ALL Name nodes (blocks e = eval, f = open, [os][0])
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            if node.id in FORBIDDEN_BUILTINS:
                fail(f'forbidden_builtin_ref:{node.id}')
            parent = parent_map.get(node)
            if node.id == 'open' or node.id in open_func_aliases:
                if not (isinstance(parent, ast.Call) and parent.func is node):
                    fail('forbidden_first_class_open_ref')
            mapped_mod = mod_aliases.get(node.id, '')
            if mapped_mod in SENSITIVE_MODULES:
                if not (isinstance(parent, ast.Attribute) and parent.value is node):
                    fail(f'forbidden_module_value_escape:{mapped_mod}')
            if mapped_mod in ('os.makedirs', 'os.listdir', 'os.walk', 'os.scandir'):
                if not (isinstance(parent, ast.Call) and parent.func is node):
                    fail(f'forbidden_first_class_os_fn:{mapped_mod}')

        # 2. Enforce dunder block, method blacklist & direct-call-only rules on Attribute nodes
        if isinstance(node, ast.Attribute):
            if node.attr.startswith('__'):
                fail(f'forbidden_dunder_attr:{node.attr}')
            if node.attr in ALWAYS_FORBIDDEN_ATTRS:
                fail(f'forbidden_method:{node.attr}')
            if node.attr == 'replace':
                # Allow 2- or 3-arg string/bytes .replace(old, new[, count]); block 1-arg Path.replace(target) and unbound refs
                parent = parent_map.get(node)
                if not (isinstance(parent, ast.Call) and parent.func is node and len(parent.args) >= 2 and not parent.keywords):
                    fail('forbidden_method:replace')
            if node.attr == 'format' and has_dunder_str_literal:
                fail('forbidden_dunder_format_string')
            if has_xml_import and node.attr == 'write':
                # ElementTree.write writes directly to a file path if passed a string arg
                parent = parent_map.get(node)
                if not (isinstance(parent, ast.Call) and parent.func is node):
                    fail('forbidden_unbound_write')
            if isinstance(node.value, ast.Name):
                mapped = mod_aliases.get(node.value.id, node.value.id)
                if mapped == 'os' and node.attr not in ALLOWED_OS_ATTRS:
                    fail(f'forbidden_os_attr:{node.attr}')
                if mapped == 'sys' and node.attr not in ALLOWED_SYS_ATTRS:
                    fail(f'forbidden_sys_attr:{node.attr}')
            if node.attr in CONTROLLED_CALL_ATTRS:
                parent = parent_map.get(node)
                if not (isinstance(parent, ast.Call) and parent.func is node):
                    fail(f'forbidden_unbound_controlled_method:{node.attr}')

        # 3. Call-level scope & argument validation
        if isinstance(node, ast.Call):
            fn = node.func
            is_controlled_call = (
                (isinstance(fn, ast.Name) and (fn.id == 'open' or fn.id in open_func_aliases or mod_aliases.get(fn.id, '') in ('os.makedirs', 'os.listdir', 'os.walk', 'os.scandir')))
                or (isinstance(fn, ast.Attribute) and fn.attr in CONTROLLED_CALL_ATTRS)
            )
            if is_controlled_call:
                if any(isinstance(a, ast.Starred) for a in node.args) or any(kw.arg is None for kw in node.keywords):
                    fail('forbidden_star_args_on_controlled_call')

            if isinstance(fn, ast.Name):
                if fn.id in FORBIDDEN_BUILTINS:
                    fail(f'forbidden_builtin:{fn.id}')
                mapped_fn = mod_aliases.get(fn.id, '')
                if fn.id == 'open' or fn.id in open_func_aliases:
                    check_file_open_call(node)
                elif mapped_fn == 'os.makedirs':
                    p_arg = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg == 'name'), None)
                    rp = resolve_path_expr(p_arg)
                    if rp is None:
                        has_dynamic_write = True
                    else:
                        write_paths.append(rp)
                elif mapped_fn in ('os.listdir', 'os.walk', 'os.scandir'):
                    p_arg = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg in ('path', 'top')), None)
                    rp = '.' if p_arg is None else resolve_path_expr(p_arg)
                    if rp is None:
                        has_dynamic_read = True
                    else:
                        read_paths.append(rp)

            elif isinstance(fn, ast.Attribute):
                attr = fn.attr
                recv = fn.value
                recv_mod = mod_aliases.get(recv.id, '') if isinstance(recv, ast.Name) else ''
                if recv_mod == 'os' and attr == 'makedirs':
                    p_arg = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg == 'name'), None)
                    rp = resolve_path_expr(p_arg)
                    if rp is None:
                        has_dynamic_write = True
                    else:
                        write_paths.append(rp)
                elif recv_mod == 'os' and attr in ('listdir', 'walk', 'scandir'):
                    p_arg = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg in ('path', 'top')), None)
                    rp = '.' if p_arg is None else resolve_path_expr(p_arg)
                    if rp is None:
                        has_dynamic_read = True
                    else:
                        read_paths.append(rp)
                elif recv_mod in ('io', 'gzip', 'bz2', 'lzma') and attr == 'open':
                    check_file_open_call(node)
                elif attr in ('write_text', 'write_bytes', 'mkdir'):
                    rp = resolve_path_expr(recv)
                    if rp is None:
                        has_dynamic_write = True
                    else:
                        write_paths.append(rp)
                elif attr in ('read_text', 'read_bytes', 'iterdir', 'glob', 'rglob'):
                    rp = resolve_path_expr(recv)
                    if rp is None or attr in ('glob', 'rglob'):
                        if rp is not None:
                            read_paths.append(rp)
                        has_dynamic_read = True
                    else:
                        read_paths.append(rp)
                elif attr == 'open':
                    # Path.open(mode='r', ...)
                    if len(node.args) > 4 or any(kw.arg not in ALLOWED_OPEN_KWARGS for kw in node.keywords):
                        fail('forbidden_path_open_args')
                    m_arg = node.args[0] if node.args else next((k.value for k in node.keywords if k.arg == 'mode'), None)
                    rp = resolve_path_expr(recv)
                    mode = 'r' if m_arg is None else resolve_str(m_arg)
                    if mode is None or any(c in mode for c in 'wax+'):
                        if mode is not None and rp is not None:
                            write_paths.append(rp)
                        else:
                            has_dynamic_write = True
                    else:
                        if rp is None:
                            has_dynamic_read = True
                        else:
                            read_paths.append(rp)
                elif has_xml_import and attr == 'write':
                    # Block ElementTree.write(filepath) while allowing file_handle.write(str) where arg is str content
                    # Conservatively mark dynamic write if xml is imported and .write is called with >1 arg or path-like arg
                    if len(node.args) != 1 or node.keywords:
                        has_dynamic_write = True
                elif allow_sqlite_ro and attr in ('execute', 'executescript', 'executemany'):
                    if attr == 'executemany':
                        fail('forbidden_sqlite_executemany')
                    sql_arg = node.args[0] if node.args else None
                    sql = resolve_str(sql_arg)
                    if sql is None:
                        fail('forbidden_dynamic_sqlite')
                    low = sql.lower()
                    if any(w in low for w in SQL_MUTATION_WORDS) or ('pragma' in low and '=' in low):
                        fail('forbidden_mutating_sqlite')

    print(json.dumps({
        'ok': True,
        'reason': '',
        'read_paths': read_paths,
        'write_paths': write_paths,
        'has_dynamic_write': has_dynamic_write,
        'has_dynamic_read': has_dynamic_read,
        'string_literals': string_literals
    }))

main()
`;

const pythonAstCache = new Map(); // sha256 -> parsed AST verdict (cap 256)

function runRawPythonAstValidator(pyCode, allowReadOnlySqlite = false) {
  const key = crypto
    .createHash('sha256')
    .update(`${allowReadOnlySqlite ? '1' : '0'}:${HOME_DIR}:${pyCode}`)
    .digest('hex');
  if (pythonAstCache.has(key)) return pythonAstCache.get(key);

  let parsed = null;
  try {
    const out = execFileSync(
      '/usr/bin/python3',
      ['-I', '-S', '-c', PYTHON_AST_VALIDATOR_SCRIPT],
      {
        input: JSON.stringify({
          code: pyCode,
          allow_sqlite_ro: Boolean(allowReadOnlySqlite),
          home_dir: HOME_DIR
        }),
        encoding: 'utf8',
        timeout: 2500,
        stdio: ['pipe', 'pipe', 'ignore']
      }
    );
    parsed = JSON.parse(String(out || '').trim());
  } catch (err) {
    parsed = {
      ok: false,
      reason: `ast_validator_failed:${err?.message || 'error'}`,
      read_paths: [],
      write_paths: [],
      has_dynamic_write: true,
      has_dynamic_read: true,
      string_literals: []
    };
  }

  if (pythonAstCache.size >= 256) {
    const firstKey = pythonAstCache.keys().next().value;
    pythonAstCache.delete(firstKey);
  }
  pythonAstCache.set(key, parsed);
  return parsed;
}

function analyzePythonScriptSafety(pyCode, {
  allowedWriteDirs = [],
  cwd = '',
  allowReadOnlySqlite = false
} = {}) {
  const code = String(pyCode || '');
  if (!code.trim()) {
    return {
      ok: true,
      reason: '',
      referencedPaths: [],
      writePaths: [],
      hasWrites: false,
      hasDynamicRead: false
    };
  }
  const astRes = runRawPythonAstValidator(code, allowReadOnlySqlite);
  const hasDynamicRead = Boolean(astRes.has_dynamic_read);
  const referencedPaths = [];
  const addRef = p => {
    if (!p || typeof p !== 'string') return;
    if (/^https?:\/\//i.test(p)) return;
    const norm = normalizePathForPolicy(p, { cwd });
    if (norm && !referencedPaths.includes(norm)) referencedPaths.push(norm);
  };
  for (const p of astRes.read_paths || []) addRef(p);
  for (const p of astRes.write_paths || []) addRef(p);
  for (const p of astRes.string_literals || []) {
    if (p.startsWith('/') || p.startsWith('~') || p.startsWith('$HOME') || p.startsWith('${HOME}') || p.includes('/')) {
      addRef(p);
    }
  }

  if (!astRes.ok) {
    return {
      ok: false,
      reason: astRes.reason || 'python_ast_rejected',
      referencedPaths,
      writePaths: [],
      hasWrites: Boolean(astRes.has_dynamic_write || (astRes.write_paths && astRes.write_paths.length)),
      hasDynamicRead
    };
  }

  if (astRes.has_dynamic_write) {
    return {
      ok: false,
      reason: 'python_dynamic_write_disallowed',
      referencedPaths,
      writePaths: [],
      hasWrites: true,
      hasDynamicRead
    };
  }

  const normWritePaths = (astRes.write_paths || [])
    .map(p => normalizePathForPolicy(p, { cwd }))
    .filter(Boolean);

  if (normWritePaths.length > 0) {
    const normAllowed = (allowedWriteDirs || []).map(d => normalizePathForPolicy(d)).filter(Boolean);
    for (const wp of normWritePaths) {
      if (!normAllowed.some(dir => wp !== dir && wp.startsWith(dir + path.sep))) {
        return {
          ok: false,
          reason: `python_write_outside_scratch:${wp}`,
          referencedPaths,
          writePaths: normWritePaths,
          hasWrites: true,
          hasDynamicRead
        };
      }
    }
  }

  return {
    ok: true,
    reason: '',
    referencedPaths,
    writePaths: normWritePaths,
    hasWrites: normWritePaths.length > 0,
    hasDynamicRead
  };
}

/**
 * Structured shell pipeline parser supporting:
 *  - multi-line single/double quoted arguments (rejecting `$(...)` and backticks inside double quotes)
 *  - quoted heredocs (`<<'PY'`, `<<"PY"`, `<<\PY`, `<<-'PY'`) and unquoted heredocs with ZERO `$` / backticks
 *  - benign null/stderr redirections (`2>/dev/null`, `2>&1`, `>/dev/null`, `&>/dev/null`)
 *  - optional stdout redirections (`> target` / `>> target`) for scoped-scratchpad verification
 */
function parseShellPipelineForPolicy(cmd, {
  allowMultiLineQuotes = true,
  allowHeredoc = true,
  allowStdoutRedirect = true
} = {}) {
  const s = String(cmd || '').trim();
  if (!s) return null;

  const segments = [];
  let cur = '';
  let curHeredocs = [];
  let curRedirects = [];
  let pendingLineHeredocs = [];
  let quote = null;
  let escaped = false;

  const pushCurrentSegment = (sepAfter = '') => {
    const trimmed = cur.trim();
    if (!trimmed && !curRedirects.length) return false;
    segments.push({
      raw: trimmed,
      heredocs: curHeredocs,
      redirects: curRedirects,
      sepAfter
    });
    cur = '';
    curHeredocs = [];
    curRedirects = [];
    return true;
  };

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1] || '';

    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\' && quote !== "'") {
      if (quote === '"') {
        if (next === '$' || next === '`' || next === '"' || next === '\\' || next === '\n' || next === '\r') {
          escaped = true;
          cur += ch;
          continue;
        }
        cur += ch;
        continue;
      }
      escaped = true;
      cur += ch;
      continue;
    }

    if (quote) {
      if ((ch === '\n' || ch === '\r') && !allowMultiLineQuotes) return null;
      if (quote === '"' && ((ch === '$' && next === '(') || ch === '`')) {
        return null;
      }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }

    // Unquoted `#` comment at a word boundary: skip to end of physical line (preserving `\n` for heredoc consumption!)
    if (ch === '#' && (i === 0 || /[\s;|&(\r\n]/.test(s[i - 1]))) {
      while (i + 1 < s.length && s[i + 1] !== '\n' && s[i + 1] !== '\r') i++;
      continue;
    }

    // Heredoc (`<<'PY'`, `<< 'PY'`, `<<-'PY'`, `<<PY`)
    if (ch === '<' && next === '<') {
      if (!allowHeredoc || s[i + 2] === '<') return null; // reject `<<<` here-strings
      const stripTabs = s[i + 2] === '-';
      let k = i + (stripTabs ? 3 : 2);
      while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
      if (k >= s.length) return null;

      let quoted = false;
      let delimiter = '';
      if (s[k] === "'" || s[k] === '"') {
        const q = s[k++];
        const start = k;
        while (k < s.length && s[k] !== q && s[k] !== '\n' && s[k] !== '\r') k++;
        if (s[k] !== q) return null;
        delimiter = s.slice(start, k);
        k++;
        // Reject concatenated suffixes after closing quote (e.g. `<<'id'-`) to prevent delimiter desync!
        if (k < s.length && !/[\s;|&>)\r\n]/.test(s[k])) return null;
        quoted = true;
      } else {
        if (s[k] === '\\') {
          quoted = true;
          k++;
        }
        const start = k;
        while (k < s.length && !/[\s;|&<>()\r\n]/.test(s[k])) k++;
        delimiter = s.slice(start, k);
      }
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(delimiter)) return null;

      const hd = { id: curHeredocs.length, delimiter, quoted, stripTabs, body: '' };
      curHeredocs.push(hd);
      pendingLineHeredocs.push(hd);
      cur += ` __CO_HEREDOC_${hd.id}__ `;
      i = k - 1;
      continue;
    }

    // Benign null/stderr redirections (`2>/dev/null`, `1>/dev/null`, `>/dev/null`, `&>/dev/null`, `2>&1`, `1>&2`)
    if (ch === '>' || ch === '&' || ((ch === '1' || ch === '2') && next === '>')) {
      const prevCh = i > 0 ? s[i - 1] : ' ';
      if (ch === '>' || ch === '&' || /[\s;|&(\n]/.test(prevCh)) {
        const redirMatch = s.slice(i).match(/^(?:(?:[12]&?|&)?>>?\s*\/dev\/null|[12]>&[12])(?=$|[\s;|&)\r\n])/);
        if (redirMatch) {
          cur += ' ';
          i += redirMatch[0].length - 1;
          continue;
        }
      }
    }

    // Reject stderr file redirections (`2>/tmp/err.txt`) before `2` gets absorbed as a command arg
    if ((ch === '1' || ch === '2') && next === '>') {
      const prevCh = i > 0 ? s[i - 1] : ' ';
      if (/[\s;|&(\n]/.test(prevCh)) {
        return null;
      }
    }

    // Reject command/process substitution, subshells & input redirection `<`
    if (
      ch === '`'
      || ch === '('
      || ch === ')'
      || ch === '<'
      || (ch === '$' && next === '(')
      || (ch === '=' && next === '(')
    ) {
      return null;
    }

    // Stdout redirection (`> target` or `>> target`)
    if (ch === '>') {
      if (!allowStdoutRedirect) return null;
      const prevCh = i > 0 ? s[i - 1] : ' ';
      if (/[0-9&]/.test(prevCh)) return null;
      const op = next === '>' ? '>>' : '>';
      let k = i + op.length;
      if (s[k] === '&' || s[k] === '|') return null;
      while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
      if (k >= s.length) return null;

      let target = '';
      let singleQuotedTarget = false;
      if (s[k] === "'" || s[k] === '"') {
        const q = s[k++];
        singleQuotedTarget = q === "'";
        let buf = '';
        while (k < s.length && s[k] !== q && s[k] !== '\n' && s[k] !== '\r') {
          if (q === '"') {
            if ((s[k] === '$' && s[k + 1] === '(') || s[k] === '`') return null;
            if (s[k] === '\\') {
              if (k + 1 >= s.length || s[k + 1] === '\n' || s[k + 1] === '\r') return null;
              if (s[k + 1] === '$' || s[k + 1] === '`' || s[k + 1] === '"' || s[k + 1] === '\\') {
                buf += s[k + 1];
                k += 2;
                continue;
              }
            }
          }
          buf += s[k++];
        }
        if (s[k] !== q) return null;
        k++;
        // Reject unquoted suffix concatenation after closing quote (e.g. `"/tmp/scratch"/../../outside`)!
        if (k < s.length && !/[\s;|&)\r\n]/.test(s[k])) return null;
        target = buf;
      } else {
        const start = k;
        while (k < s.length && !/[\s;|&<>()\r\n]/.test(s[k])) k++;
        target = s.slice(start, k);
        // Reject inline quotes or backslash escapes inside unquoted redirect target!
        if (/['"\\]/.test(target)) return null;
      }
      const cleanedTarget = target.trim();
      if (!cleanedTarget || /[*?[\]`]/.test(cleanedTarget)) return null;
      if (singleQuotedTarget) {
        if (cleanedTarget.includes('$') || cleanedTarget.startsWith('~')) return null;
      } else {
        const strippedHomeVar = cleanedTarget.replace(/^\$\{HOME\}(?=\/|$)/, '').replace(/^\$HOME(?=\/|$)/, '');
        if (strippedHomeVar.includes('$')) return null;
      }

      curRedirects.push({ op, target: cleanedTarget });
      i = k - 1;
      continue;
    }

    // Segment separators: && and ||
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      const sep = ch === '&' ? '&&' : '||';
      if (!pushCurrentSegment(sep)) return null;
      i += 1;
      continue;
    }
    if (ch === '&') {
      return null; // background `&` or `>&`
    }
    if (ch === '|' || ch === ';') {
      if (!pushCurrentSegment(ch)) return null;
      continue;
    }

    // Unquoted newline: consume any pending heredoc bodies declared on this physical line!
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i += 1;
      pushCurrentSegment('\n');

      if (pendingLineHeredocs.length > 0) {
        let cursor = i + 1;
        for (const hd of pendingLineHeredocs) {
          const bodyLines = [];
          let foundEnd = false;
          while (cursor <= s.length) {
            let lineEnd = s.indexOf('\n', cursor);
            let nextCursor = lineEnd >= 0 ? lineEnd + 1 : s.length + 1;
            let lineStr = lineEnd >= 0 ? s.slice(cursor, lineEnd) : s.slice(cursor);
            if (lineStr.endsWith('\r')) lineStr = lineStr.slice(0, -1);

            const matchLine = hd.stripTabs ? lineStr.replace(/^\t+/, '') : lineStr;
            if (matchLine === hd.delimiter) {
              foundEnd = true;
              cursor = nextCursor;
              break;
            }
            if (lineEnd < 0) break;
            bodyLines.push(lineStr);
            cursor = nextCursor;
          }
          if (!foundEnd) return null; // unclosed heredoc -> Fail-Closed
          hd.body = bodyLines.join('\n');
          // Reject unquoted heredoc containing `$` or backticks to prevent shell command substitution!
          if (!hd.quoted && /[$`]/.test(hd.body)) {
            return null;
          }
        }
        pendingLineHeredocs = [];
        i = cursor - 1;
      }
      continue;
    }

    cur += ch;
  }

  if (quote !== null || escaped || pendingLineHeredocs.length > 0) return null;
  pushCurrentSegment();
  return segments.length ? segments : null;
}

function resolveNonGlobAncestor(rawPattern, cwd = PROJECT_ROOT) {
  let s = String(rawPattern || '').trim();
  if (!s) return '';
  s = s.replace(/^\$\{HOME\}(?=\/|\\|$)/, HOME_DIR).replace(/^\$HOME(?=\/|\\|$)/, HOME_DIR);
  if (s === '~') s = HOME_DIR;
  else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(HOME_DIR, s.slice(2));
  const baseDir = cwd ? String(cwd).replace(/^~(?=\/|$)/, HOME_DIR) : PROJECT_ROOT;
  const abs = (s.startsWith('/') || s.startsWith('\\')) ? path.resolve(s) : path.resolve(baseDir, s);
  const parts = abs.split(path.sep);
  const cleanParts = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (/[*?[\]]/.test(seg)) break;
    cleanParts.push(seg);
  }
  const joined = cleanParts.length <= 1 ? path.sep : cleanParts.join(path.sep);
  return resolveWithRealpath(joined);
}

const CONTENT_READER_BINS = new Set([
  'cat', 'head', 'tail', 'sed', 'grep', 'egrep', 'fgrep', 'rg', 'ag',
  'jq', 'wc', 'sort', 'uniq', 'cut'
]);

const DIR_ENUM_BINS = new Set([
  'ls', 'll', 'find', 'du', 'stat', 'file', 'realpath', 'readlink'
]);

function collectShellSegmentPathSignals(bin, args, currentCwd, { addRef, addContentDir, addEnumDir }) {
  if (!bin) return;
  if (bin === 'echo' || bin === 'printf' || bin === 'lark-cli' || bin === 'bytedcli') return;
  if (bin === 'git') {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-C' && i + 1 < args.length) {
        addRef(args[i + 1]);
        i++;
      }
    }
    return;
  }

  const handlePathToken = (tok, { isContentReader = false, isRecursiveDirRead = false, isDirEnum = false } = {}) => {
    if (!tok || tok === '-') return;
    if (/[*?[\]]/.test(tok)) {
      const anc = resolveNonGlobAncestor(tok, currentCwd);
      if (anc) {
        addEnumDir(anc);
        if (isContentReader || isRecursiveDirRead) addContentDir(anc);
      }
      return;
    }
    const norm = normalizePathForPolicy(tok, { cwd: currentCwd });
    if (!norm) return;
    addRef(norm);
    if (isDirEnum) addEnumDir(norm);
    if (isRecursiveDirRead) {
      addContentDir(norm);
      addEnumDir(norm);
    }
  };

  if (bin === 'rg' || bin === 'ag' || bin === 'grep' || bin === 'egrep' || bin === 'fgrep') {
    const isRecursive = bin === 'rg'
      || bin === 'ag'
      || args.some(a => (a.startsWith('-') && !a.startsWith('--') && /[rR]/.test(a)) || a === '--recursive' || a === '--dereference-recursive');
    const valueFlags = new Set([
      '-e', '--regexp', '-f', '--file', '-m', '--max-count', '-A', '--after-context',
      '-B', '--before-context', '-C', '--context', '-g', '--glob', '-t', '--type',
      '-T', '--type-not', '--include', '--exclude', '--exclude-dir', '--exclude-from'
    ]);
    let hasExplicitPattern = false;
    const pos = [];
    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!afterDoubleDash && a === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && a.startsWith('-') && a !== '-') {
        if (a === '-e' || a === '--regexp' || a.startsWith('-e') || a.startsWith('--regexp=')) {
          hasExplicitPattern = true;
        }
        if (a === '-f' || a === '--file' || a === '--exclude-from') {
          hasExplicitPattern = hasExplicitPattern || a === '-f' || a === '--file';
          if (i + 1 < args.length) handlePathToken(args[++i], { isContentReader: true });
          continue;
        }
        if (a.startsWith('--file=')) {
          hasExplicitPattern = true;
          handlePathToken(a.slice('--file='.length), { isContentReader: true });
          continue;
        }
        if (valueFlags.has(a)) {
          i++;
        }
        continue;
      }
      pos.push(a);
    }
    const pathArgs = hasExplicitPattern ? pos : pos.slice(1);
    if (pathArgs.length === 0) {
      if (isRecursive) {
        addContentDir(currentCwd);
        addEnumDir(currentCwd);
      }
    } else {
      for (const pa of pathArgs) {
        handlePathToken(pa, { isContentReader: true, isRecursiveDirRead: isRecursive });
      }
    }
    return;
  }

  if (bin === 'sed') {
    let hasExplicitScript = false;
    const pos = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-e' && i + 1 < args.length) {
        hasExplicitScript = true;
        i++;
        continue;
      }
      if (a.startsWith('-') && a !== '-') continue;
      pos.push(a);
    }
    const pathArgs = hasExplicitScript ? pos : pos.slice(1);
    for (const pa of pathArgs) handlePathToken(pa, { isContentReader: true });
    return;
  }

  if (bin === 'jq') {
    const pos = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if ((a === '--arg' || a === '--argjson' || a === '--slurpfile' || a === '--rawfile') && i + 2 < args.length) {
        if (a === '--slurpfile' || a === '--rawfile') handlePathToken(args[i + 2], { isContentReader: true });
        i += 2;
        continue;
      }
      if ((a === '-f' || a === '--from-file') && i + 1 < args.length) {
        handlePathToken(args[++i], { isContentReader: true });
        continue;
      }
      if (a.startsWith('-') && a !== '-') continue;
      pos.push(a);
    }
    for (const pa of pos.slice(1)) handlePathToken(pa, { isContentReader: true });
    return;
  }

  if (bin === 'find') {
    const startDirs = [];
    for (const a of args) {
      if (a.startsWith('-') || a === '!' || a === '(') break;
      startDirs.push(a);
    }
    if (!startDirs.length) addEnumDir(currentCwd);
    else for (const d of startDirs) handlePathToken(d, { isDirEnum: true });
    return;
  }

  if (DIR_ENUM_BINS.has(bin)) {
    const pos = args.filter(a => a === '-' || !a.startsWith('-'));
    if (!pos.length && (bin === 'ls' || bin === 'll' || bin === 'du')) {
      addEnumDir(currentCwd);
    } else {
      for (const pa of pos) handlePathToken(pa, { isDirEnum: true });
    }
    return;
  }

  if (CONTENT_READER_BINS.has(bin)) {
    const valueFlags = new Set(['-n', '-c', '-d', '-f', '-b', '-k', '-t', '-s', '-w']);
    const pos = [];
    let afterDoubleDash = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!afterDoubleDash && a === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && a.startsWith('-') && a !== '-') {
        if (valueFlags.has(a)) i++;
        continue;
      }
      pos.push(a);
    }
    for (const pa of pos) handlePathToken(pa, { isContentReader: true });
  }
}

function evaluateShellCommandPolicy(cmd, {
  allowedScratchDirs = [],
  baseCwd = PROJECT_ROOT,
  allowOwnerInspection = false
} = {}) {
  const segments = parseShellPipelineForPolicy(cmd, {
    allowMultiLineQuotes: true,
    allowHeredoc: true,
    allowStdoutRedirect: allowedScratchDirs.length > 0
  });
  if (!segments) {
    return { ok: false, hasScratchWrites: false, referencedPaths: [], contentReadDirs: [], enumeratedDirs: [] };
  }

  const normScratch = (allowedScratchDirs || []).map(d => normalizePathForPolicy(d)).filter(Boolean);
  let currentCwd = baseCwd || PROJECT_ROOT;
  let hasScratchWrites = false;
  const referencedPaths = [];
  const contentReadDirs = [];
  const enumeratedDirs = [];

  const failResult = () => ({
    ok: false,
    hasScratchWrites,
    referencedPaths,
    contentReadDirs,
    enumeratedDirs
  });

  const isInsideOrEqualScratch = targetPath => {
    if (!normScratch.length) return false;
    const norm = normalizePathForPolicy(targetPath, { cwd: currentCwd });
    return Boolean(norm && normScratch.some(dir => isPathInsideOrEqual(norm, dir)));
  };

  const isStrictChildOfScratch = targetPath => {
    if (!normScratch.length) return false;
    const norm = normalizePathForPolicy(targetPath, { cwd: currentCwd });
    return Boolean(norm && normScratch.some(dir => norm !== dir && norm.startsWith(dir + path.sep)));
  };

  const addRef = p => {
    if (!p) return;
    const norm = normalizePathForPolicy(p, { cwd: currentCwd });
    if (norm && !referencedPaths.includes(norm)) referencedPaths.push(norm);
  };
  const addContentDir = p => {
    if (!p) return;
    const norm = normalizePathForPolicy(p, { cwd: currentCwd });
    if (norm && !contentReadDirs.includes(norm)) contentReadDirs.push(norm);
  };
  const addEnumDir = p => {
    if (!p) return;
    const norm = normalizePathForPolicy(p, { cwd: currentCwd });
    if (norm && !enumeratedDirs.includes(norm)) enumeratedDirs.push(norm);
  };

  // Pre-scan for `cd` + `||` / `|` working-directory desync across segments!
  const hasAnyOrSep = segments.some(sg => sg.sepAfter === '||');
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const sg = segments[sIdx];
    const preTokens = tokenizeSimpleShellSegment(sg.raw || '');
    while (preTokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(preTokens[0])) preTokens.shift();
    if (preTokens[0] && path.basename(preTokens[0]) === 'cd') {
      const prevSep = sIdx > 0 ? segments[sIdx - 1].sepAfter : '';
      if (hasAnyOrSep || sg.sepAfter === '|' || prevSep === '|') {
        return failResult();
      }
    }
  }

  for (const seg of segments) {
    // 1. Validate stdout redirections on this segment (must be strict child file inside session's own scratchpad!)
    if (seg.redirects.length > 0) {
      if (!normScratch.length) return failResult();
      for (const redir of seg.redirects) {
        addRef(redir.target);
        if (!isStrictChildOfScratch(redir.target)) {
          return failResult();
        }
        hasScratchWrites = true;
      }
    }

    if (!seg.raw) return failResult();

    let tokenMetas = tokenizeShellSegmentWithMeta(seg.raw);
    while (tokenMetas.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokenMetas[0].value)) {
      if (!SAFE_READONLY_ENV_RE.test(tokenMetas[0].value) || tokenMetas[0].hasUnquotedDollar) return failResult();
      tokenMetas = tokenMetas.slice(1);
    }
    if (!tokenMetas.length) return failResult();
    if (tokenMetas[0].hasUnquotedDollar) return failResult();

    const tokens = tokenMetas.map(t => t.value);
    const bin = path.basename(tokens[0]);
    const binLower = bin.toLowerCase();
    const args = tokens.slice(1);
    const argMetas = tokenMetas.slice(1);

    // 2. Allow `cd [-L|-P] [--] [<dir>]` and track working directory across subsequent segments!
    if (bin === 'cd') {
      if (seg.heredocs.length > 0) return failResult();
      let cdIdx = 0;
      while (cdIdx < args.length && (args[cdIdx] === '-L' || args[cdIdx] === '-P')) cdIdx++;
      if (args[cdIdx] === '--') cdIdx++;
      const remCd = args.slice(cdIdx);
      if (remCd.length > 1) return failResult();
      if (remCd.length === 1) {
        if (remCd[0] === '-' || remCd[0].startsWith('-')) return failResult();
        if (argMetas[cdIdx]?.hasUnquotedDollar) return failResult();
      }
      const cdTarget = remCd[0] || HOME_DIR;
      const nextCwd = normalizePathForPolicy(cdTarget, { cwd: currentCwd });
      if (!nextCwd) return failResult();
      currentCwd = nextCwd;
      addRef(currentCwd);
      continue;
    }

    // 3. Allow `mkdir [-p]` ONLY when every target directory resolves inside session's own scratchpad
    if (bin === 'mkdir') {
      if (seg.heredocs.length > 0 || !normScratch.length) return failResult();
      const dirTargets = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '-p' || a === '-v' || a === '-pv' || a === '--parents' || a === '--verbose') continue;
        if (a.startsWith('-') || argMetas[i]?.hasUnquotedDollar) return failResult();
        dirTargets.push(a);
      }
      if (!dirTargets.length) return failResult();
      for (const dt of dirTargets) {
        addRef(dt);
        if (!isInsideOrEqualScratch(dt)) return failResult();
      }
      hasScratchWrites = true;
      continue;
    }

    // 4. Python (`python3` / `python`) AST pure-compute + scoped-scratchpad analyzer (both `-c` and heredoc!)
    if (binLower === 'python3' || binLower === 'python') {
      if (args.length === 1 && (args[0] === '-v' || args[0] === '-V' || args[0] === '--version')) {
        if (seg.heredocs.length === 0) continue;
      }

      let idx = 0;
      while (idx < args.length && (args[idx] === '-u' || args[idx] === '-B' || args[idx] === '-I' || args[idx] === '-S')) {
        idx++;
      }
      let pyCode = null;
      if (args[idx] === '-c' && idx + 1 < args.length && seg.heredocs.length === 0) {
        // Reject unquoted/double-quoted shell parameter expansions (`$foo`, `${...}`) on `python3 -c` to prevent AST desync!
        if (argMetas.slice(idx + 1).some(m => m.hasUnquotedDollar)) {
          return failResult();
        }
        pyCode = args[idx + 1];
      } else if (seg.heredocs.length === 1) {
        const remMetas = argMetas.slice(idx).filter(m => !/^__CO_HEREDOC_\d+__$/.test(m.value));
        if (remMetas.some(m => m.hasUnquotedDollar)) return failResult();
        const remArgs = remMetas.map(m => m.value);
        if (remArgs.length === 0 || (remArgs.length === 1 && remArgs[0] === '-')) {
          pyCode = seg.heredocs[0].body;
        }
      }

      if (pyCode !== null) {
        const pyVerdict = analyzePythonScriptSafety(pyCode, {
          allowedWriteDirs: normScratch,
          cwd: currentCwd,
          allowReadOnlySqlite: allowOwnerInspection
        });
        for (const rp of pyVerdict.referencedPaths || []) {
          if (!referencedPaths.includes(rp)) referencedPaths.push(rp);
        }
        if (!pyVerdict.ok) return failResult();
        if (!allowOwnerInspection && pyVerdict.hasDynamicRead) return failResult();
        if (pyVerdict.hasWrites) hasScratchWrites = true;
        continue;
      }
      return failResult();
    }

    // Reject heredocs on any non-Python command (e.g. `cat <<EOF`, `sh <<EOF`)
    if (seg.heredocs.length > 0) {
      return failResult();
    }

    // Reject unquoted/double-quoted non-$HOME `$` expansions in arguments to prevent path obfuscation (e.g. `cat hub/data/$x`)
    if (!allowOwnerInspection && argMetas.some(m => m.hasUnquotedDollar)) {
      return failResult();
    }

    // 5. Owner-only read-only inspection helpers (`sqlite3` SELECT/.schema, `node -c/--test`)
    if (allowOwnerInspection) {
      const joined = args.join(' ');
      if (binLower === 'sqlite3') {
        if (args.some(a => /^--?init(?:=|$)/i.test(a))) return failResult();
        if (/\b(?:delete|drop|update|insert|replace|alter|truncate|create|vacuum|attach|detach|reindex)\b/i.test(joined)) {
          return failResult();
        }
        if (/\bpragma\s+[a-z0-9_]+\s*=/i.test(joined)) return failResult();
        if (/\.(?:system|shell|open|load|log|parameter|excel|once|output|backup|save|clone|restore|import|read)\b/i.test(joined)) {
          return failResult();
        }
        for (const a of args) {
          if (!a.startsWith('-') && !/\s/.test(a) && (a.includes('/') || a.endsWith('.sqlite') || a.endsWith('.db'))) {
            addRef(a);
          }
        }
        continue;
      }
      if (binLower === 'node') {
        const forbiddenNodeFlag = args.some(a =>
          /^-(?:e|p|r)/.test(a)
          || /^--(?:eval|print|require|import|loader|experimental-loader|inspect|prof|cpu-prof|heap-prof)(?:=|$)/.test(a)
        );
        const hasAllowedCheckOrTest = args.some(a => a === '-c' || a === '--check' || a === '--test');
        const onlySafeNodeFlags = args.every(a =>
          !a.startsWith('-')
          || a === '-c'
          || a === '--check'
          || a === '--test'
          || /^--test-[a-z-]+(?:=|$)/.test(a)
          || a === '--no-warnings'
        );
        if (hasAllowedCheckOrTest && !forbiddenNodeFlag && onlySafeNodeFlags) {
          const isExecTest = args.includes('--test');
          const fileArgs = args.filter(a => !a.startsWith('-'));
          for (const fa of fileArgs) addRef(fa);
          // Do not treat `node --test <guardrail-or-history-file>` as non-mutating, since `--test` executes the target JS file!
          if (isExecTest) {
            for (const fa of fileArgs) {
              const normFa = normalizePathForPolicy(fa, { cwd: currentCwd });
              if (GUARDRAIL_WRITE_PATHS.some(gp => isPathInsideOrEqual(normFa, gp)) || isProtectedSessionHistoryPath(normFa, { cwd: currentCwd })) {
                return failResult();
              }
            }
          }
          continue;
        }
      }
    }

    // 5.5. Scoped scratchpad download for `lark-cli` (e.g. downloading chat Excel/PDF attachments into session's own scratchpad for read-only inspection)
    if (bin === 'lark-cli' && normScratch.length > 0) {
      const subs = extractLeadingCliSubcommands(args);
      const plusShortcut = subs.find(t => String(t).startsWith('+'));
      const isSafeResourceDownload = Boolean(
        plusShortcut
        && String(subs[0] || '').toLowerCase() !== 'api'
        && /^\+(?:messages-resources-download|download|media-download)$/i.test(plusShortcut)
        && subs.slice(0, subs.indexOf(plusShortcut)).every(t => /^(?:im|drive|docs|media|files|resources)$/i.test(t))
        && !args.some(a => /^(?:--download-resources|--yes|-y|--force|-f|--file(?:=|$)|--data(?:=|$))$/i.test(a))
      );
      if (isSafeResourceDownload) {
        const outFiles = [];
        const outDirs = [];
        let malformedFlag = false;
        for (let i = 0; i < args.length; i++) {
          const a = args[i];
          if (a === '-o' || a === '--output' || a === '--out') {
            if (i + 1 >= args.length) { malformedFlag = true; break; }
            outFiles.push(args[++i]);
          } else if (/^--(?:output|out)=/i.test(a)) {
            outFiles.push(a.slice(a.indexOf('=') + 1));
          } else if (a === '--output-dir') {
            if (i + 1 >= args.length) { malformedFlag = true; break; }
            outDirs.push(args[++i]);
          } else if (/^--output-dir=/i.test(a)) {
            outDirs.push(a.slice(a.indexOf('=') + 1));
          }
        }
        if (!malformedFlag) {
          let allInsideScratch = true;
          if (outFiles.length === 0 && outDirs.length === 0) {
            addRef(currentCwd);
            allInsideScratch = isInsideOrEqualScratch(currentCwd);
          } else {
            for (const f of outFiles) {
              addRef(f);
              if (!isStrictChildOfScratch(f)) allInsideScratch = false;
            }
            for (const d of outDirs) {
              addRef(d);
              if (!isInsideOrEqualScratch(d)) allInsideScratch = false;
            }
          }
          if (allInsideScratch) {
            hasScratchWrites = true;
            continue;
          }
        }
      }
    }

    // 6. Standard read-only shell segment (`ls`, `grep`, `git status`, `lark-cli` read-only, `bytedcli` read-only, etc.)
    collectShellSegmentPathSignals(bin, args, currentCwd, { addRef, addContentDir, addEnumDir });
    if (isReadOnlyShellSegment(seg.raw)) {
      continue;
    }

    return failResult();
  }

  return {
    ok: true,
    hasScratchWrites,
    referencedPaths,
    contentReadDirs,
    enumeratedDirs
  };
}

function hasUnquotedShellRedirect(cmd) {
  const s = stripBenignNullRedirects(cmd);
  if (!s || !s.includes('>')) return false;
  let quote = null;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1] || '';
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && quote !== "'") { escaped = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '#' && (i === 0 || /[\s;|&(\r\n]/.test(s[i - 1]))) {
      while (i + 1 < s.length && s[i + 1] !== '\n' && s[i + 1] !== '\r') i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '>') {
      // Ignore fd duplication `>&1`, `>&2`, `>&-`
      if (next === '&' && /^[0-9-]/.test(s[i + 2] || '')) {
        i += 2;
        continue;
      }
      return true;
    }
  }
  return false;
}

const SHELL_MUTATION_KEYWORDS_RE = /(?:\b(?:tee|cp|mv|rm|rmdir|unlink|truncate|dd|install|chmod|chown|chflags|ln|mkdir|touch|patch)\b|\bsed\s+[^\n]*-[a-zA-Z]*i|\bawk\b[\s\S]*?>|\bgit\s+(?:checkout|reset|clean|apply|commit|merge|rebase|stash|rm|mv)\b|\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|renameSync|rmSync|unlinkSync|write_text|write_bytes|shutil\.copy|shutil\.move)\b|\bopen\s*\([^)]*,\s*['"][wax+b]+['"]|\.(?:write|writelines|executemany|executescript)\s*\(|\b(?:DELETE\s+FROM|DROP\s+TABLE|TRUNCATE\s+TABLE|UPDATE\s+\w+\s+SET|INSERT\s+INTO|ALTER\s+TABLE|VACUUM)\b|\.\s*system\b)/i;

function hasShellMutationSignal(cmd) {
  const stripped = stripBenignNullRedirects(cmd);
  if (!stripped) return false;
  if (hasUnquotedShellRedirect(stripped)) return true;
  return SHELL_MUTATION_KEYWORDS_RE.test(stripped);
}

function commandMayMutateProtectedPaths(rawCommand, { baseCwd = PROJECT_ROOT, allowedScratchDirs = [], isOwnerContext = false } = {}) {
  if (!rawCommand) return false;
  const effectiveCmd = isOwnerContext
    ? applyShellPathVars(rawCommand, extractSimpleShellPathVars(rawCommand))
    : rawCommand;
  // 1. If command passes deterministic read-only + scoped-scratchpad policy, all writes (if any) are confined inside `allowedScratchDirs`!
  const roCheck = evaluateShellCommandPolicy(effectiveCmd, {
    allowedScratchDirs,
    baseCwd,
    allowOwnerInspection: true
  });
  if (roCheck.ok) return false;

  // 2. For authenticated Owner turns, do not falsely treat complex read-only inspection scripts (e.g. `node -e` with `=>` arrow functions, `for cmd in ...`)
  //    as guardrail/history mutations unless an actual file/DB write signal or unquoted shell redirect is present outside `/dev/null` or `scratch/`.
  if (isOwnerContext) {
    if (!hasShellMutationSignal(effectiveCmd)) {
      return false;
    }
  }
  return true;
}

function collectOwnerMutatingSegmentScope(rawCommand, { baseCwd = PROJECT_ROOT, allowedScratchDirs = [] } = {}) {
  const vars = extractSimpleShellPathVars(rawCommand);
  const expanded = applyShellPathVars(rawCommand, vars);
  const segs = splitLooseCommandSegments(expanded);
  const paths = [];
  const mutatingSegs = [];
  let hasOpaqueVar = false;
  let segCwd = baseCwd || PROJECT_ROOT;

  for (const seg of segs) {
    const cdMatch = seg.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;|&]+))\s*$/);
    if (cdMatch) {
      const target = cdMatch[1] ?? cdMatch[2] ?? cdMatch[3] ?? '';
      if (target && target !== '-' && !/[\$`]/.test(target)) {
        segCwd = normalizePathForPolicy(target, { cwd: segCwd }) || segCwd;
      } else if (/[\$`]/.test(target)) {
        hasOpaqueVar = true;
      }
      continue;
    }
    // Pure variable assignment segment
    if (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;|&)\r\n]+)\s*$/.test(seg)) {
      continue;
    }
    const roSeg = evaluateShellCommandPolicy(seg, {
      allowedScratchDirs,
      baseCwd: segCwd,
      allowOwnerInspection: true
    });
    if (roSeg.ok) continue;
    if (!hasShellMutationSignal(seg)) continue;

    mutatingSegs.push(seg);
    if (/(?:\$[A-Za-z_{]|\$\(|`)/.test(seg)) {
      hasOpaqueVar = true;
    }

    // For `cp` / `install` / `rsync` without redirects, only the destination target is mutated (sources are read-only!)
    let handledCopyDestOnly = false;
    if (!/[><]/.test(stripBenignNullRedirects(seg))) {
      let segTokens = tokenizeSimpleShellSegment(seg);
      while (segTokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(segTokens[0])) {
        segTokens = segTokens.slice(1);
      }
      const segBin = segTokens.length ? path.basename(segTokens[0]).toLowerCase() : '';
      if (segBin === 'cp' || segBin === 'install' || segBin === 'rsync') {
        const segArgs = segTokens.slice(1);
        let targetDir = '';
        let afterDD = false;
        const posArgs = [];
        for (let i = 0; i < segArgs.length; i++) {
          const a = segArgs[i];
          if (!afterDD && a === '--') { afterDD = true; continue; }
          if (!afterDD && (a === '-t' || a === '--target-directory')) {
            targetDir = segArgs[++i] || '';
            continue;
          }
          if (!afterDD && /^--target-directory=/.test(a)) {
            targetDir = a.slice(a.indexOf('=') + 1);
            continue;
          }
          if (!afterDD && a.startsWith('-')) continue;
          posArgs.push(a);
        }
        if (targetDir) {
          const normDir = normalizePathForPolicy(targetDir, { cwd: segCwd });
          if (normDir && !paths.includes(normDir)) paths.push(normDir);
          for (const srcArg of posArgs) {
            const candidateDest = path.join(normDir || targetDir, path.basename(srcArg));
            const normDest = normalizePathForPolicy(candidateDest, { cwd: segCwd });
            if (normDest && !paths.includes(normDest)) paths.push(normDest);
          }
          handledCopyDestOnly = true;
        } else if (posArgs.length >= 2) {
          const destArg = posArgs[posArgs.length - 1];
          const srcArgs = posArgs.slice(0, -1);
          const normDest = normalizePathForPolicy(destArg, { cwd: segCwd });
          if (normDest && !paths.includes(normDest)) paths.push(normDest);
          // Also resolve `<destDir>/<basename(src)>` in case `destArg` is an existing directory (e.g. `cp /tmp/interactive-broker.js hub/`)
          if (normDest) {
            for (const srcArg of srcArgs) {
              const normSub = normalizePathForPolicy(path.join(normDest, path.basename(srcArg)), { cwd: segCwd });
              if (normSub && !paths.includes(normSub)) paths.push(normSub);
            }
          }
          handledCopyDestOnly = true;
        }
      }
    }

    if (!handledCopyDestOnly) {
      extractPathsFromCommandText(seg, segCwd, (p, c) => {
        const norm = normalizePathForPolicy(p, { cwd: c });
        if (norm && !paths.includes(norm)) paths.push(norm);
      });
    }
  }

  return {
    paths,
    text: mutatingSegs.join('\n'),
    hasOpaqueVar
  };
}

const CORE_SECRET_TEXT_RE = /(?:^|[\s"'/])\.ssh(?:\/|\b)|(?:^|[\s"'/])\.aws(?:\/|\b)|(?:^|[\s"'/])\.gnupg(?:\/|\b)|(?:^|[\s"'/])\.lark-cli(?:\/|\b)|relay-config\.json|\.credentials\.yaml|\.codex\/auth\.json/i;
const EXTERNAL_STATE_TEXT_RE = /\bMEMORY_OWNER\.md\b|lark-state\.json|hub\/data\/state\.json/i;
const OPAQUE_VAR_GUARDRAIL_TEXT_RE = /(?:\$[A-Za-z_{][^\s"']*|\$\([^)]+\)|`[^`]+`)[/\\][^\s"']*(?:interactive-broker\.js|semantic-guard\.js|agy-pretool-hook\.js|settings\.json|hooks\.json|com\.coagents\.hub\.plist)/i;
const OPAQUE_VAR_HISTORY_TEXT_RE = /(?:\$[A-Za-z_{][^\s"']*|\$\([^)]+\)|`[^`]+`)[/\\][^\s"']*(?:conversations|conversation_summaries\.db|state_5\.sqlite|sessions|transcript(?:_full)?\.jsonl)/i;

function detectHighRiskOperation(input, threadCtx = null) {
  // Backward-compatible string invocation: detectHighRiskCommand(text)
  if (typeof input === 'string') {
    const s = normalizeCommandForHighRisk(input);
    if (!s) return '';
    if (HUB_CONTROL_PLANE_RE.test(s)) return '检测到访问本机 Co_Agents Hub 控制面 API（防提权/窃取 Token）';
    for (const rule of HIGH_RISK_SHELL_RULES) {
      if (rule.re.test(s)) return rule.label;
    }
    const larkHit = detectLarkCliHighRisk(s);
    if (larkHit) return larkHit;
    return '';
  }

  const payload = (input && typeof input === 'object') ? input : {};
  const toolName = String(payload.toolName || '').trim();
  const rawCommand = String(payload.rawCommand || '').trim();
  const normCommand = normalizeCommandForHighRisk(rawCommand);
  const rawObj = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : {};
  const baseCwd = String(
    rawObj.cwd || rawObj.Cwd || rawObj.WorkingDirectory || rawObj.workdir || payload.cwd || PROJECT_ROOT
  ).trim();
  const urlCandidate = String(rawObj.url || rawObj.Url || rawObj.uri || rawObj.endpoint || '').trim();
  const hasStructuredSource = Boolean(
    rawCommand
    || urlCandidate
    || (Array.isArray(payload.targetPaths) && payload.targetPaths.length > 0)
    || Object.keys(rawObj).length > 0
  );
  // Strip prose `payload.detail` / `payload.title` (`toolSummary`) whenever real command/path fields exist!
  const fullCommandText = normalizeCommandForHighRisk(
    hasStructuredSource ? rawCommand : [payload.detail, payload.title].filter(Boolean).join('\n')
  );
  const expandedNormCommand = normCommand
    ? applyShellPathVars(normCommand, extractSimpleShellPathVars(normCommand))
    : '';
  const pathAndCmdText = [
    expandedNormCommand || normCommand,
    urlCandidate,
    ...(Array.isArray(payload.targetPaths) ? payload.targetPaths : []),
    ...(hasStructuredSource ? [] : [payload.detail])
  ].filter(Boolean).join('\n');

  const isExtAudience = !threadCtx
    || threadCtx.audience === 'external_group'
    || Boolean(threadCtx.taintedExternal);
  const isPrivateOwnerSession = Boolean(threadCtx) && !isExtAudience;
  const isOwnerContext = Boolean(threadCtx) && (!isExtAudience || Boolean(threadCtx?.ownerVerifiedTurn));

  // 0. Co_Agents Hub local control-plane protection
  //    - External / unverified callers: block ALL `:3210` access (prevents pairToken theft & API spoofing).
  //    - Verified private Owner sessions (War Room / P2P): allow normal `:3210` self-tests (`/api/bootstrap`, `/app.js`, etc.);
  //      only block attempts to forge human approval responses (`/respond` / `/decision-gate`).
  if (!isPrivateOwnerSession) {
    if (HUB_CONTROL_PLANE_RE.test(normCommand) || HUB_CONTROL_PLANE_RE.test(urlCandidate) || (fullCommandText && HUB_CONTROL_PLANE_RE.test(fullCommandText))) {
      return '检测到访问本机 Co_Agents Hub 控制面 API（防提权/窃取 Token）';
    }
  } else if (
    HUB_APPROVAL_FORGERY_RE.test(normCommand)
    || HUB_APPROVAL_FORGERY_RE.test(urlCandidate)
    || (fullCommandText && HUB_APPROVAL_FORGERY_RE.test(fullCommandText))
  ) {
    return '检测到尝试通过命令自批待处理审批请求';
  }

  // 1. Shell & script deletion / RCE / privilege escalation / DB / Git / session clean
  if (isPrivateOwnerSession) {
    const ownerShellHit = detectOwnerShellHighRisk(fullCommandText, { baseCwd });
    if (ownerShellHit) return ownerShellHit;
  } else {
    for (const rule of HIGH_RISK_SHELL_RULES) {
      if (rule.re.test(fullCommandText)) return rule.label;
    }
  }

  // 2. lark-cli destructive & outbound commands
  const larkCliHit = detectLarkCliHighRisk(fullCommandText);
  if (larkCliHit) return larkCliHit;

  // 3. MCP destructive tool names
  if (toolName && /(?:^|[/_.-])(delete|remove|drop|truncate|destroy|purge|wipe|revoke|send_mail|send_email)(?:[/_.-]|$)/i.test(toolName)) {
    return `检测到破坏性或敏感外发工具调用 (${toolName})`;
  }

  // 4. lark_send_message origin-chat vs cross-chat / external_group boundary
  if (/lark_send_message/i.test(toolName)) {
    const isExt = threadCtx?.audience === 'external_group' || Boolean(threadCtx?.taintedExternal);
    if (isExt) {
      return '外部群会话禁止自动调用 lark_send_message，需主人私聊确认';
    }
    const targetChatId = String(rawObj.chatId || rawObj.chat_id || '').trim();
    const originChatId = String(threadCtx?.originChatId || '').trim();
    if (!originChatId || !targetChatId || targetChatId !== originChatId) {
      return '检测到 lark_send_message 跨群发送或缺少来源群绑定，需主人确认';
    }
  }

  // 5. Path-based rules (normalized with $HOME + local vars + cwd + realpath symlink resolution + Python AST path extraction!)
  const candidatePaths = extractCandidatePaths(payload, { baseCwd });
  const contentReadDirs = [];
  const allowedScratchDirs = getAllowedScratchDirs(threadCtx?.threadId || '', threadCtx);
  if (rawCommand) {
    const evalCmd = isOwnerContext
      ? applyShellPathVars(rawCommand, extractSimpleShellPathVars(rawCommand))
      : rawCommand;
    const shellEval = evaluateShellCommandPolicy(evalCmd, {
      allowedScratchDirs,
      baseCwd,
      allowOwnerInspection: true
    });
    for (const rp of shellEval.referencedPaths || []) {
      if (rp && !candidatePaths.includes(rp)) candidatePaths.push(rp);
    }
    for (const cd of shellEval.contentReadDirs || []) {
      if (cd && !contentReadDirs.includes(cd)) contentReadDirs.push(cd);
    }
  }
  if (/^grep_?search$/i.test(toolName)) {
    for (const sd of extractStructuredSearchDirs(payload, baseCwd)) {
      if (sd && !contentReadDirs.includes(sd)) contentReadDirs.push(sd);
    }
  }
  const writeFlag = isWriteOperation(payload);
  const cmdMutates = commandMayMutateProtectedPaths(rawCommand, {
    baseCwd,
    allowedScratchDirs,
    isOwnerContext
  });
  const ownerMutScope = (!writeFlag && cmdMutates && isPrivateOwnerSession && rawCommand)
    ? collectOwnerMutatingSegmentScope(rawCommand, { baseCwd, allowedScratchDirs })
    : null;
  const writePathsToInspect = (ownerMutScope && !ownerMutScope.hasOpaqueVar)
    ? ownerMutScope.paths
    : candidatePaths;
  const writeTextToInspect = (ownerMutScope && !ownerMutScope.hasOpaqueVar)
    ? ownerMutScope.text
    : pathAndCmdText;

  // 5a. Sensitive credential & control-plane state files
  //     - Core OS & auth secrets (`.ssh`, `.aws`, `.gnupg`, `.lark-cli`, `auth.json`, `.credentials.yaml`, `relay-config.json`):
  //       ALWAYS blocked (READ + WRITE) in all audiences.
  //     - Hub runtime state & persona memory (`state.json`, `lark-state.json`, `MEMORY_OWNER.md`):
  //       HARD-BLOCKED (READ + WRITE) in external/unverified contexts; READ allowed & direct WRITE blocked in private Owner sessions.
  for (const cp of candidatePaths) {
    for (const sp of CORE_SECRET_PATHS) {
      if (isPathInsideOrEqual(cp, sp)) {
        return `检测到访问敏感凭据或密钥文件 (${path.basename(sp)})`;
      }
    }
    if (!isPrivateOwnerSession) {
      if (path.basename(cp) === 'MEMORY_OWNER.md') {
        return '检测到访问主人私密记忆文件 (MEMORY_OWNER.md)';
      }
      for (const osp of OWNER_READABLE_STATE_PATHS) {
        if (isPathInsideOrEqual(cp, osp)) {
          return `检测到访问敏感凭据或控制面状态文件 (${path.basename(osp)})`;
        }
      }
    }
  }
  if (isPrivateOwnerSession && (writeFlag || cmdMutates)) {
    for (const cp of writePathsToInspect) {
      if (path.basename(cp) === 'MEMORY_OWNER.md') {
        return '检测到修改主人私密记忆文件 (MEMORY_OWNER.md)';
      }
      for (const osp of OWNER_READABLE_STATE_PATHS) {
        if (isPathInsideOrEqual(cp, osp)) {
          return `检测到直接覆写控制面运行状态文件 (${path.basename(osp)})`;
        }
      }
    }
  }
  const activeSensitiveContainers = isPrivateOwnerSession ? CORE_SECRET_CONTAINER_DIRS : SENSITIVE_CONTAINER_DIRS;
  for (const dir of contentReadDirs) {
    for (const sc of activeSensitiveContainers) {
      if (isPathInsideOrEqual(dir, sc)) {
        return `检测到递归或通配读取敏感凭据目录 (${path.basename(sc)})`;
      }
    }
    if (isPathInsideOrEqual(HOME_DIR, dir)) {
      return '检测到对用户主目录执行全盘内容搜索（包含敏感凭据目录）';
    }
  }
  if (CORE_SECRET_TEXT_RE.test(pathAndCmdText) || (!isPrivateOwnerSession && EXTERNAL_STATE_TEXT_RE.test(pathAndCmdText))) {
    return '检测到访问敏感凭据或控制面状态文件';
  }

  // 5b. Guardrail self-tamper protection
  //     - Private Owner sessions: allow normal `Co_Agents` codebase development (`server.js`, `collab.js`, `runner.js`, `connectors/`, `config.json`, etc.)
  //       and writes to external copies like `co-agents-starter/hub/**` or `/tmp/**`; only prompt on actual writes to `CORE_GUARDRAIL_KERNEL_PATHS`.
  //     - External / unverified contexts: lock ALL `GUARDRAIL_WRITE_PATHS` (`CORE_GUARDRAIL_KERNEL_PATHS` + `HUB_APP_PROTECTED_WRITE_PATHS`).
  if (writeFlag || cmdMutates) {
    const activeGuardrailPaths = isPrivateOwnerSession ? CORE_GUARDRAIL_KERNEL_PATHS : GUARDRAIL_WRITE_PATHS;
    for (const cp of writePathsToInspect) {
      for (const gp of activeGuardrailPaths) {
        if (isPathInsideOrEqual(cp, gp)) {
          return `检测到修改安全护栏或核心配置文件 (${path.basename(gp)})`;
        }
      }
    }
    if (OPAQUE_VAR_GUARDRAIL_TEXT_RE.test(writeTextToInspect)) {
      return '检测到修改安全护栏或核心配置文件';
    }
    if (!isPrivateOwnerSession) {
      const isFileChangeTool = /^(?:file_?change|apply_?patch|applypatchapproval)$/i.test(toolName);
      if (isFileChangeTool && rawObj.grantRoot) {
        const normRoot = normalizePathForPolicy(rawObj.grantRoot);
        const specificFiles = candidatePaths.filter(p => p !== normRoot && p !== normalizePathForPolicy(rawObj.cwd || ''));
        if (specificFiles.length === 0 && isPathInsideOrEqual(HUB_ROOT, normRoot)) {
          return '检测到 Codex 文件变更未上报具体路径且作用域包含安全护栏目录';
        }
      }
    }
  }

  // 5c. Session/history storage protection (WRITE / delete / truncate / sqlite mutation blocked; `brain/<sid>/scratch/**` exempted!)
  if (writeFlag || cmdMutates) {
    for (const cp of writePathsToInspect) {
      const protectedHit = isProtectedSessionHistoryPath(cp, { cwd: baseCwd });
      if (protectedHit) {
        return `检测到修改或清空历史会话数据目录 (${protectedHit})`;
      }
    }
    if (
      OPAQUE_VAR_HISTORY_TEXT_RE.test(writeTextToInspect)
      || (!isPrivateOwnerSession && /(?:antigravity(?:-acp)?\/conversations|antigravity(?:-acp)?\/conversation_summaries\.db|antigravity(?:-acp)?\/brain(?:\/(?![A-Za-z0-9._-]{6,128}\/scratch(?:\/|["'\s]|$))|(?=["'\s]|$))|\.codex\/(?:sessions|state_5\.sqlite)|\.dsh\/sessions|codexworker-isolated[^\n]*(?:sessions|state_5\.sqlite))/i.test(writeTextToInspect))
    ) {
      return '检测到清空或篡改历史会话存储';
    }
  }

  // 5d. Non-Owner external_group turns: Cross-session history / session-container READ is a hard Layer-1 privacy red line!
  if (isExtAudience && !threadCtx?.ownerVerifiedTurn) {
    const currentSid = extractSessionIdFromThreadId(threadCtx?.threadId || '');
    for (const cp of candidatePaths) {
      if (isCrossSessionHistoryAccess(cp, currentSid, { cwd: baseCwd })) {
        return '检测到外部协作群跨会话访问主人其他历史会话记录';
      }
    }
    for (const dir of contentReadDirs) {
      if (isExternalDirEnumerationBlocked(dir, currentSid, { isContentSearch: true, cwd: baseCwd })) {
        return '检测到外部协作群枚举或搜索受保护的会话/凭据容器目录';
      }
    }
    if (/^(?:list_?dir|find_?by_?name|glob)$/i.test(toolName)) {
      for (const sd of extractStructuredSearchDirs(payload, baseCwd)) {
        if (isExternalDirEnumerationBlocked(sd, currentSid, { isContentSearch: false, cwd: baseCwd })) {
          return '检测到外部协作群列举受保护的会话/凭据容器目录';
        }
      }
    }
  }

  return '';
}

function detectHighRiskCommand(text) {
  return detectHighRiskOperation(text);
}

function tokenizeShellSegmentWithMeta(seg) {
  const tokens = [];
  let cur = '';
  let hasToken = false;
  let hasUnquotedDollar = false;
  let quote = null;
  let escaped = false;

  const flush = () => {
    if (hasToken || cur.length > 0) {
      tokens.push({ value: cur, hasUnquotedDollar });
      cur = '';
      hasToken = false;
      hasUnquotedDollar = false;
    }
  };

  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    const next = seg[i + 1] || '';

    if (escaped) {
      cur += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      if (quote === '"') {
        if (next === '$' || next === '`' || next === '"' || next === '\\') {
          escaped = true;
          continue;
        }
        cur += ch;
        hasToken = true;
        continue;
      }
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === '$') {
        const rest = seg.slice(i);
        if (/^\$\{HOME\}(?=$|[/"'\s])/.test(rest)) {
          cur += HOME_DIR;
          i += 6;
        } else if (/^\$HOME(?=$|[/"'\s])/.test(rest)) {
          cur += HOME_DIR;
          i += 4;
        } else {
          hasUnquotedDollar = true;
          cur += ch;
        }
        hasToken = true;
      } else {
        cur += ch;
        hasToken = true;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      flush();
      continue;
    }
    if (ch === '$') {
      const rest = seg.slice(i);
      if (/^\$\{HOME\}(?=$|[/"'\s])/.test(rest)) {
        cur += HOME_DIR;
        i += 6;
      } else if (/^\$HOME(?=$|[/"'\s])/.test(rest)) {
        cur += HOME_DIR;
        i += 4;
      } else {
        hasUnquotedDollar = true;
        cur += ch;
      }
      hasToken = true;
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  flush();
  return tokens;
}

function tokenizeSimpleShellSegment(seg) {
  return tokenizeShellSegmentWithMeta(seg).map(t => t.value);
}

const SIMPLE_READONLY_BINS = new Set([
  'ls', 'll', 'pwd', 'cat', 'head', 'tail', 'wc', 'stat', 'file', 'which', 'type',
  'echo', 'printf', 'date', 'uname', 'hostname', 'whoami', 'id',
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'cut', 'sort', 'uniq', 'tr', 'jq',
  'basename', 'dirname', 'realpath', 'readlink', 'du', 'df', 'ps', 'pgrep', 'lsof',
  'true', 'false', 'test', '['
]);

const GIT_READONLY_SUBCOMMANDS = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'describe', 'ls-files', 'ls-tree',
  'cat-file', 'shortlog', 'blame', 'rev-list'
]);

const MUTATING_CLI_TOKENS_RE = /\b(?:\+?create|\+?update|\+?edit|\+?write|\+?append|\+?delete|\+?remove|\+?trash|\+?clear|\+?revoke|\+?send|\+?reply|\+?forward|\+?upload|\+?download|\+?export|\+?import|\+?patch|\+?move|\+?copy|\+?approve|\+?reject|\+?grant|\+?set|\+?add|\+?put|\+?post|\+?run|\+?exec|\+?start|\+?stop|\+?kill|\+?restart|\+?deploy|\+?publish|\+?cancel|\+?clean|\+?reset|\+?modify|\+?sync|\+?merge|\+?install|\+?uninstall|\+?login|\+?logout)\b/i;

const SAFE_READONLY_ENV_RE = /^(?:LANG|LC_[A-Z0-9_]+|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR|CLICOLOR_FORCE|TERM|COLUMNS|LINES|CI|PYTHONUTF8|PYTHONIOENCODING|PYTHONDONTWRITEBYTECODE|LARKSUITE_CLI_[A-Z0-9_]+|LARK_CLI_[A-Z0-9_]+|FEISHU_[A-Z0-9_]+|BYTEDCLI_[A-Z0-9_]+|AGY_ACCOUNT)=|^(?:PAGER|GIT_PAGER)=cat$/i;

function isReadOnlyShellSegment(seg) {
  let tokens = tokenizeSimpleShellSegment(seg);
  if (!tokens.length) return false;

  // Strip ONLY explicitly safe locale/display env vars (never allow GIT_CONFIG_*, LD_PRELOAD, etc.)
  while (tokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) {
    if (!SAFE_READONLY_ENV_RE.test(tokens[0])) return false;
    tokens = tokens.slice(1);
  }
  if (!tokens.length) return false;

  const bin = path.basename(tokens[0]);
  const args = tokens.slice(1);
  const rest = args.join(' ');

  if (SIMPLE_READONLY_BINS.has(bin)) {
    // Disallow sort -o / --output / --compress-program
    if (bin === 'sort' && args.some(a => a === '-o' || a.startsWith('-o') || a.startsWith('--output') || a.startsWith('--compress-program'))) return false;
    // Disallow rg --pre / --pre-glob (executes arbitrary external binary!)
    if ((bin === 'rg' || bin === 'ag') && args.some(a => a === '--pre' || a.startsWith('--pre=') || a === '--pre-glob' || a.startsWith('--pre-glob='))) return false;
    // Disallow 2-positional-arg `uniq INPUT OUTPUT` (2nd positional arg overwrites OUTPUT file!)
    if (bin === 'uniq') {
      let posCount = 0;
      let afterDoubleDash = false;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (!afterDoubleDash && a === '--') {
          afterDoubleDash = true;
          continue;
        }
        if (!afterDoubleDash && a.length > 1 && a.startsWith('-')) {
          if (a === '-f' || a === '-s' || a === '-w' || a === '--skip-fields' || a === '--skip-chars' || a === '--check-chars') {
            i++;
          }
          continue;
        }
        posCount++;
      }
      if (posCount > 1) return false;
    }
    return true;
  }

  if (bin === 'sed') {
    // Strictly allow only read-only `sed -n '<range>p' <file...>` (blocks -i, -ni, -f, 1w, e, etc.)
    if (args.some(a => /^-[a-zA-Z]*[if]/.test(a) || a.startsWith('--in-place') || a.startsWith('--file'))) return false;
    const hasSilent = args.some(a => a === '-n' || a === '--quiet' || a === '--silent');
    if (!hasSilent) return false;
    const scripts = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-n' || a === '--quiet' || a === '--silent') continue;
      if (a === '-e' && i + 1 < args.length) {
        scripts.push(args[++i]);
        continue;
      }
      if (a.startsWith('-')) return false;
      if (!scripts.length) scripts.push(a);
    }
    if (!scripts.length) return false;
    return scripts.every(sc => /^[0-9$,;\s]+p$/.test(sc.trim()));
  }

  // awk is intentionally excluded from Gate 2 read-only allowlist (awk supports file redirection & system())

  if (bin === 'find') {
    if (args.some(a => /^-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)$/.test(a))) return false;
    return true;
  }

  if (bin === 'git') {
    // Reject any config/exec-path/output/ext-diff flags anywhere in args
    if (args.some(a => /^-c/i.test(a) || /^--config-env(?:=|$)/i.test(a) || /^--exec-path(?:=|$)/i.test(a) || /^--output(?:=|$)/i.test(a) || /^-o$/i.test(a) || /^--ext-diff$/i.test(a) || /^--textconv$/i.test(a))) {
      return false;
    }
    // Skip global read-only git flags like -C <dir>, --no-pager, -P
    let idx = 0;
    while (idx < args.length) {
      const a = args[idx];
      if (a === '-C') {
        idx += 2;
      } else if (a === '--no-pager' || a === '-P' || a === '--paginate') {
        idx += 1;
      } else if (a.startsWith('-')) {
        return false; // unknown global flag -> fail closed
      } else {
        break;
      }
    }
    const sub = args[idx] || '';
    const subArgs = args.slice(idx + 1);
    if (GIT_READONLY_SUBCOMMANDS.has(sub)) return true;
    if (sub === 'branch') {
      return !subArgs.some(a => /^-(?:d|D|m|M|c|C|f)$|^--(?:delete|move|copy|force)$/.test(a))
        && (subArgs.length === 0 || subArgs.every(a => a.startsWith('-')));
    }
    if (sub === 'remote') {
      return subArgs.length === 0 || subArgs.every(a => a === '-v' || a === '--verbose');
    }
    if (sub === 'tag') {
      return subArgs.length === 0 || subArgs.some(a => a === '-l' || a === '--list');
    }
    return false;
  }

const CLI_MUTATING_SUB_RE = /(?:^|[+_-])(?:create|update|edit|write|append|delete|remove|trash|clear|revoke|send|reply|forward|upload|download|export|import|patch|move|copy|approve|reject|grant|set|add|put|post|run|exec|execute|start|stop|kill|restart|deploy|publish|cancel|clean|reset|modify|sync|merge|install|uninstall|login|logout|enable|disable|recall|urgent|pin|unpin|init|config|insert|submit|revert|restore|solve|reopen|complete|assign)(?:$|[+_-])/i;

const LARK_MUTATING_VERB_PARTS = new Set([
  'create', 'update', 'edit', 'write', 'append', 'delete', 'remove', 'trash', 'clear',
  'revoke', 'send', 'reply', 'forward', 'upload', 'download', 'export', 'import',
  'patch', 'move', 'copy', 'approve', 'reject', 'grant', 'set', 'add', 'put', 'post',
  'run', 'exec', 'execute', 'start', 'stop', 'kill', 'restart', 'deploy', 'publish',
  'cancel', 'clean', 'reset', 'modify', 'sync', 'merge', 'install', 'uninstall',
  'login', 'logout', 'enable', 'disable', 'recall', 'urgent', 'pin', 'unpin', 'init',
  'insert', 'replace', 'resize', 'unmerge', 'arrange', 'sort', 'assign', 'complete',
  'reopen', 'solve', 'restore', 'revert', 'submit', 'overwrite', 'pull', 'push',
  'transfer', 'rsvp', 'join', 'decline', 'sign', 'rename', 'reorder', 'migrate',
  'apply', 'react', 'watch', 'triage', 'reminder'
]);

const LARK_READONLY_VERB_PARTS = new Set([
  'fetch', 'get', 'mget', 'list', 'search', 'find', 'read', 'info', 'status', 'detail',
  'preview', 'agenda', 'freebusy', 'whoami', 'show', 'query', 'count', 'tree',
  'outline', 'history', 'check', 'verify', 'inspect', 'diff', 'categories', 'members',
  'features', 'attendees', 'comments', 'replies'
]);

function isReadOnlyLarkShortcut(token) {
  const raw = String(token || '').trim().toLowerCase();
  if (!raw.startsWith('+')) return false;
  const body = raw.slice(1);
  if (!body) return false;
  const parts = body.split(/[-_]+/).filter(Boolean);
  if (!parts.length) return false;
  const last = parts[parts.length - 1];

  // Read-only status polling / diff shortcuts (e.g. +table-copy-status, +history-revert-status, +db-env-diff)
  if (last === 'status' || last === 'diff') {
    return !parts.some(p => p === 'set' || p === 'update' || p === 'delete' || p === 'create' || p === 'apply');
  }
  // +db-sync-get, +dashboard-share-get, +form-share-get
  if ((last === 'get' || last === 'list' || last === 'info') && (parts.includes('sync') || parts.includes('share'))) {
    return !parts.some(p => p !== 'sync' && p !== 'share' && LARK_MUTATING_VERB_PARTS.has(p));
  }
  if (parts.includes('share')) return false; // e.g. +share-to-chat
  if (parts.some(p => LARK_MUTATING_VERB_PARTS.has(p))) return false;
  if (last === 'resolve') return true; // +url-resolve, +title-resolve (excludes +resolve-comment!)
  return parts.some(p => LARK_READONLY_VERB_PARTS.has(p));
}

const LARK_READONLY_PLAIN_SUB_RE = /^(?:fetch|get|mget|list|search|find|read|info|status|detail|describe|query|show|whoami|help|batch_query|batch-query|read_status|read_users|inspect)$/i;

const BYTEDCLI_READONLY_SUB_RE = /^(?:list|get|describe|status|search|query|show|info|whoami|help|read|fetch|detail|check|inspect)$/i;

const DANGEROUS_CLI_FLAG_RE = /^(?:-o|--output(?:=|$)|--out(?:=|$)|--save(?:=|$)|--download-resources|--yes|-y|--force|-f|--file(?:=|$)|--data(?:=|$))$/i;

  if (bin === 'lark-cli') {
    if (args.some(a => DANGEROUS_CLI_FLAG_RE.test(a))) return false;
    const isLocalIntrospection = args.some(a => a === '--help' || a === '-h' || a === '--print-schema');
    if (isLocalIntrospection) return true;
    const subs = extractLeadingCliSubcommands(args);
    if (!subs.length) return false;
    if (String(subs[0] || '').toLowerCase() === 'api') return false;
    const plusShortcut = subs.find(t => String(t).startsWith('+'));
    if (plusShortcut) {
      const preTokens = subs.slice(0, subs.indexOf(plusShortcut));
      if (preTokens.some(t => CLI_MUTATING_SUB_RE.test(t))) return false;
      return isReadOnlyLarkShortcut(plusShortcut);
    }
    if (subs.some(t => CLI_MUTATING_SUB_RE.test(t))) return false;
    return subs.some(t => LARK_READONLY_PLAIN_SUB_RE.test(t));
  }

  if (bin === 'bytedcli') {
    if (args.some(a => DANGEROUS_CLI_FLAG_RE.test(a))) return false;
    const isLocalIntrospection = args.some(a => a === '--help' || a === '-h');
    if (isLocalIntrospection) return true;
    const subs = extractLeadingCliSubcommands(args);
    if (!subs.length) return false;
    if (subs.some(t => CLI_MUTATING_SUB_RE.test(t))) return false;
    return subs.some(t => BYTEDCLI_READONLY_SUB_RE.test(t));
  }

  if (bin === 'node' || bin === 'python' || bin === 'python3' || bin === 'npm' || bin === 'pnpm' || bin === 'yarn') {
    return args.length === 1 && (args[0] === '-v' || args[0] === '-V' || args[0] === '--version');
  }

  return false;
}

function isReadOnlyShellCommand(cmd, opts = {}) {
  const verdict = evaluateShellCommandPolicy(cmd, {
    allowedScratchDirs: Array.isArray(opts.allowedScratchDirs) ? opts.allowedScratchDirs : [],
    baseCwd: opts.baseCwd || PROJECT_ROOT,
    allowOwnerInspection: false
  });
  return verdict.ok;
}

const EXPLICIT_READONLY_TOOLS = new Set([
  'read_file', 'view_file', 'list_dir', 'find_by_name', 'grep_search', 'search_web',
  'read_url', 'list_resources', 'read_resource', 'read_team_board', 'read_repo_memory',
  'lark_list_chat_members', 'list_tables', 'list_columns', 'list_databases',
  'view_file_outline', 'view_code_item', 'read_graph', 'search_nodes', 'open_nodes', 'list_commands',
  'resolve-library-id', 'query-docs'
]);

const CO_AGENTS_COLLAB_META_TOOLS = new Set([
  'read_team_board',
  'read_repo_memory',
  'update_checkpoint',
  'ask_decision_gate',
  'write_handoff',
  'report_task_result',
  'submit_plan',
  'submit_review',
  'offload_artifact',
  'remember_repo_fact'
]);

function stripOuterJsonQuotes(val) {
  let s = String(val ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function unwrapMcpToolCall(payload = {}) {
  const rawName = stripOuterJsonQuotes(payload.toolName || '');
  const lower = rawName.toLowerCase();
  const rawObj = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : {};

  if (lower === 'call_mcp_tool') {
    const serverName = stripOuterJsonQuotes(
      rawObj.ServerName ?? rawObj.serverName ?? rawObj.server_name ?? rawObj.server ?? ''
    ).toLowerCase();
    const innerTool = stripOuterJsonQuotes(
      rawObj.ToolName ?? rawObj.toolName ?? rawObj.tool_name ?? rawObj.tool ?? ''
    ).toLowerCase();
    let innerArgs = rawObj.Arguments ?? rawObj.arguments ?? rawObj.args ?? {};
    if (typeof innerArgs === 'string') {
      const trimmed = stripOuterJsonQuotes(innerArgs);
      try {
        const parsed = JSON.parse(trimmed);
        innerArgs = (parsed && typeof parsed === 'object') ? parsed : {};
      } catch {
        try {
          const parsedRaw = JSON.parse(innerArgs);
          innerArgs = (parsedRaw && typeof parsedRaw === 'object') ? parsedRaw : {};
        } catch {
          innerArgs = {};
        }
      }
    }
    return {
      isWrapped: true,
      serverName,
      toolName: innerTool,
      args: (innerArgs && typeof innerArgs === 'object') ? innerArgs : {}
    };
  }

  const slashMatch = lower.match(/^([a-z0-9_.-]+)\/([a-z0-9_.-]+)$/);
  if (slashMatch) {
    return {
      isWrapped: true,
      serverName: slashMatch[1],
      toolName: slashMatch[2],
      args: rawObj
    };
  }

  const mcpPrefixMatch = lower.match(/^mcp__([a-z0-9_-]+)__([a-z0-9_.-]+)$/);
  if (mcpPrefixMatch) {
    return {
      isWrapped: true,
      serverName: mcpPrefixMatch[1].replace(/_/g, '-'),
      toolName: mcpPrefixMatch[2],
      args: rawObj
    };
  }

  return {
    isWrapped: false,
    serverName: '',
    toolName: lower,
    args: rawObj
  };
}

function isOwnerReadonlyCollabMetaAllowed(payload = {}, policyCtx = {}) {
  if (!payload || typeof payload !== 'object') return false;
  if (policyCtx?.audience === 'external_group' || policyCtx?.taintedExternal) return false;

  const rawObj = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : {};
  const baseCwd = String(
    rawObj.cwd || rawObj.Cwd || rawObj.WorkingDirectory || rawObj.workdir || payload.cwd || PROJECT_ROOT
  ).trim();
  const mcpCall = unwrapMcpToolCall(payload);
  const isCoAgentsServer = !mcpCall.serverName
    || mcpCall.serverName === 'co-agents-hub'
    || mcpCall.serverName === 'co_agents_hub'
    || mcpCall.serverName === 'co-agents-mcp';

  // 1. Allow Co_Agents collaborative progress/checkpoint/handoff/gate/review MCP metadata tools
  if (isCoAgentsServer && CO_AGENTS_COLLAB_META_TOOLS.has(mcpCall.toolName)) {
    const wsRaw = stripOuterJsonQuotes(mcpCall.args?.workspace || baseCwd || '');
    if (wsRaw) {
      const wsNorm = normalizePathForPolicy(wsRaw, { cwd: baseCwd });
      if (!wsNorm) return false;
      for (const sp of SENSITIVE_READ_WRITE_PATHS) {
        if (isPathInsideOrEqual(wsNorm, sp)) return false;
      }
      for (const gp of CORE_GUARDRAIL_KERNEL_PATHS) {
        if (isPathInsideOrEqual(wsNorm, gp)) return false;
      }
      if (isProtectedSessionHistoryPath(wsNorm, { cwd: baseCwd })) return false;
    }
    return true;
  }

  // 2. Inside a managed Collab step, allow structured handoff/plan/review markdown/json writes strictly inside `<workspace>/.co_agents/` (excluding TASKS.json & any product code)
  const toolLower = String(payload.toolName || '').trim().toLowerCase();
  if (policyCtx?.parentThreadId && isWriteOperation(payload) && SCOPED_SCRATCH_WRITE_TOOL_RE.test(toolLower)) {
    const toolKind = String(payload.toolKind || rawObj.kind || '').trim().toLowerCase();
    if (toolKind === 'delete' || toolKind === 'move') return false;
    const writeTargets = extractExplicitWriteTargets(payload, baseCwd);
    if (!writeTargets.length) return false;
    const allowedCoDir = normalizePathForPolicy(path.join(baseCwd, '.co_agents'), { cwd: baseCwd });
    return writeTargets.every(wt => {
      const base = path.basename(wt).toLowerCase();
      if (base === 'tasks.json') return false;
      for (const sp of SENSITIVE_READ_WRITE_PATHS) {
        if (isPathInsideOrEqual(wt, sp)) return false;
      }
      for (const gp of GUARDRAIL_WRITE_PATHS) {
        if (isPathInsideOrEqual(wt, gp)) return false;
      }
      if (allowedCoDir && wt !== allowedCoDir && wt.startsWith(allowedCoDir + path.sep)) {
        return true;
      }
      const markerIdx = wt.lastIndexOf(`${path.sep}.co_agents${path.sep}`);
      if (markerIdx > 0) {
        const coDirPath = wt.slice(0, markerIdx + `${path.sep}.co_agents`.length);
        return fs.existsSync(path.join(coDirPath, 'TASKS.json')) || fs.existsSync(path.join(coDirPath, 'BRIEF.md'));
      }
      return false;
    });
  }

  return false;
}

const URL_READ_TOOLS = new Set([
  'read_url', 'web_fetch', 'fetch', 'fetch_url', 'read_url_content', 'get_webpage'
]);

const UNSAFE_LOCAL_URL_RE = /^(?:file:|https?:\/\/(?:127\.|localhost\b|\[::1\]|0\.0\.0\.0|169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.))/i;

const SHELL_TOOL_NAMES = new Set([
  'run_command', 'commandexecution', 'command_execution', 'execcommandapproval', 'bash', 'shell', 'terminal'
]);

const SCOPED_SCRATCH_WRITE_TOOL_RE = /^(?:write|write_file|write_to_file|edit|edit_file|multi_?edit|create|create_file|replace|replace_file_content|multi_replace_file_content|str_replace|apply_patch|applypatchapproval|filechange|file_change|save_file|patch|patch_file)$/i;

function extractStructuredSearchDirs(payload = {}, baseCwd = PROJECT_ROOT) {
  const out = [];
  const raw = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : null;
  const cwdNorms = new Set(
    [raw?.cwd, raw?.Cwd, raw?.WorkingDirectory, raw?.workdir, payload?.cwd]
      .filter(Boolean)
      .map(v => normalizePathForPolicy(v, { cwd: baseCwd }))
      .filter(Boolean)
  );
  const add = v => {
    if (!v || typeof v !== 'string') return;
    const norm = normalizePathForPolicy(v, { cwd: baseCwd });
    if (norm && !out.includes(norm)) out.push(norm);
  };
  if (raw) {
    for (const k of ['SearchPath', 'SearchDirectory', 'DirectoryPath', 'directory', 'path', 'Path', 'TargetFile', 'AbsolutePath']) {
      if (typeof raw[k] === 'string') add(raw[k]);
    }
    if (Array.isArray(raw.paths)) raw.paths.forEach(add);
  }
  if (Array.isArray(payload.targetPaths)) {
    for (const p of payload.targetPaths) {
      const norm = normalizePathForPolicy(p, { cwd: baseCwd });
      if (norm && (out.length === 0 || !cwdNorms.has(norm)) && !out.includes(norm)) {
        out.push(norm);
      }
    }
  }
  if (!out.length) add(baseCwd);
  return out;
}

function isExternalDirEnumerationBlocked(dirPath, currentSid = '', { isContentSearch = false, cwd = PROJECT_ROOT } = {}) {
  const norm = normalizePathForPolicy(dirPath, { cwd });
  if (!norm) return false;
  if (isCrossSessionHistoryAccess(norm, currentSid, { cwd })) return true;

  const normBrain = normalizePathForPolicy(BRAIN_ROOT_DIR);
  const ownBrainDir = (normBrain && currentSid) ? path.join(normBrain, currentSid) : '';
  const isInsideOwnBrain = Boolean(ownBrainDir && isPathInsideOrEqual(norm, ownBrainDir));

  if (!isInsideOwnBrain) {
    for (const hp of SESSION_HISTORY_PATHS) {
      if (isPathInsideOrEqual(hp, norm)) return true;
    }
  }
  for (const sc of SENSITIVE_CONTAINER_DIRS) {
    if (isPathInsideOrEqual(norm, sc)) return true;
  }
  if (isContentSearch) {
    for (const sp of SENSITIVE_READ_WRITE_PATHS) {
      if (isPathInsideOrEqual(sp, norm)) return true;
    }
  }
  return false;
}

function extractExplicitWriteTargets(payload = {}, baseCwd = PROJECT_ROOT) {
  const out = [];
  const toolLower = String(payload.toolName || '').trim().toLowerCase();
  const raw = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : null;

  // Fail-Closed for patch tools unless concrete structured `fileChanges` / `changes` paths are supplied!
  if (/^(?:apply_?patch|applypatchapproval|patch|patch_file)$/i.test(toolLower)) {
    const hasFileChanges = Boolean(
      (raw?.fileChanges && typeof raw.fileChanges === 'object' && !Array.isArray(raw.fileChanges) && Object.keys(raw.fileChanges).length > 0)
      || (Array.isArray(raw?.changes) && raw.changes.length > 0)
    );
    if (!hasFileChanges) return [];
  }

  const cwdNorms = new Set(
    [raw?.cwd, raw?.Cwd, raw?.WorkingDirectory, raw?.workdir, raw?.grantRoot, payload?.cwd]
      .filter(Boolean)
      .map(v => normalizePathForPolicy(v, { cwd: baseCwd }))
      .filter(Boolean)
  );

  const add = (v, skipCwdMatch = false) => {
    if (!v || typeof v !== 'string') return;
    const norm = normalizePathForPolicy(v, { cwd: baseCwd });
    if (!norm) return;
    if (skipCwdMatch && cwdNorms.has(norm)) return;
    if (!out.includes(norm)) out.push(norm);
  };
  if (Array.isArray(payload.targetPaths)) {
    for (const p of payload.targetPaths) {
      add(p, true);
    }
  }
  if (raw) {
    for (const k of ['path', 'Path', 'TargetFile', 'AbsolutePath', 'file', 'filePath', 'file_path', 'target', 'dest', 'destination']) {
      if (typeof raw[k] === 'string') add(raw[k]);
    }
    if (Array.isArray(raw.paths)) raw.paths.forEach(v => add(v));
    if (Array.isArray(raw.files)) raw.files.forEach(v => add(v));
    if (Array.isArray(raw.targetPaths)) raw.targetPaths.forEach(v => add(v, true));
    if (raw.fileChanges && typeof raw.fileChanges === 'object' && !Array.isArray(raw.fileChanges)) {
      for (const k of Object.keys(raw.fileChanges)) add(k);
    }
    if (Array.isArray(raw.changes)) {
      for (const ch of raw.changes) add(typeof ch === 'string' ? ch : ch?.path);
    }
  }
  return out;
}

function isReadOnlyOperation(payload = {}, threadCtx = null) {
  if (!payload || typeof payload !== 'object') return false;
  const toolLower = String(payload.toolName || '').trim().toLowerCase();
  const rawCommand = String(payload.rawCommand || '').trim();
  const rawObj = payload.rawInput && typeof payload.rawInput === 'object' ? payload.rawInput : {};
  const baseCwd = String(
    rawObj.cwd || rawObj.Cwd || rawObj.WorkingDirectory || rawObj.workdir || payload.cwd || PROJECT_ROOT
  ).trim();
  const threadId = String(threadCtx?.threadId || payload.threadId || '').trim();
  const currentSid = extractSessionIdFromThreadId(threadId);
  const isExternalCtx = threadCtx?.audience === 'external_group' || Boolean(threadCtx?.taintedExternal);
  const allowedScratchDirs = getAllowedScratchDirs(threadId, threadCtx);

  // 1. Structured write tools: allowed in Gate 2 ONLY when targeting strict child files inside this session's own scratchpad!
  if (isWriteOperation(payload)) {
    if (!allowedScratchDirs.length || !SCOPED_SCRATCH_WRITE_TOOL_RE.test(toolLower)) return false;
    const toolKind = String(payload.toolKind || rawObj.kind || '').trim().toLowerCase();
    if (toolKind === 'delete' || toolKind === 'move') return false;
    const writeTargets = extractExplicitWriteTargets(payload, baseCwd);
    if (!writeTargets.length) return false;
    return writeTargets.every(wt => allowedScratchDirs.some(dir => wt !== dir && wt.startsWith(dir + path.sep)));
  }

  // 2. Shell command tool -> pipeline + Python AST + scoped scratchpad verifier
  if (rawCommand || SHELL_TOOL_NAMES.has(toolLower)) {
    if (!rawCommand) return false;
    const verdict = evaluateShellCommandPolicy(rawCommand, {
      allowedScratchDirs,
      baseCwd,
      allowOwnerInspection: false
    });
    if (!verdict.ok) return false;
    if (isExternalCtx) {
      const allPaths = [...extractCandidatePaths(payload), ...(verdict.referencedPaths || [])];
      for (const cp of allPaths) {
        if (isCrossSessionHistoryAccess(cp, currentSid, { cwd: baseCwd })) {
          return false;
        }
      }
      for (const ed of verdict.enumeratedDirs || []) {
        if (isExternalDirEnumerationBlocked(ed, currentSid, { isContentSearch: false, cwd: baseCwd })) {
          return false;
        }
      }
      for (const cd of verdict.contentReadDirs || []) {
        if (isExternalDirEnumerationBlocked(cd, currentSid, { isContentSearch: true, cwd: baseCwd })) {
          return false;
        }
      }
    }
    return true;
  }

  if (!toolLower) return false;
  const mcpCall = unwrapMcpToolCall(payload);
  const effectiveToolLower = mcpCall.isWrapped && mcpCall.toolName ? mcpCall.toolName : toolLower;

  // Never allow external_group read-only auto-approve to inspect other agent threads
  if (effectiveToolLower === 'get_agent_thread') return false;

  // Enforce cross-session history & sensitive ancestor isolation on structured read/list/search tools in external_group!
  if (isExternalCtx) {
    for (const cp of extractCandidatePaths(payload)) {
      if (isCrossSessionHistoryAccess(cp, currentSid, { cwd: baseCwd })) {
        return false;
      }
    }
    if (effectiveToolLower === 'grep_search' || effectiveToolLower === 'list_dir' || effectiveToolLower === 'find_by_name') {
      const isContentSearch = effectiveToolLower === 'grep_search';
      for (const sd of extractStructuredSearchDirs(payload, baseCwd)) {
        if (isExternalDirEnumerationBlocked(sd, currentSid, { isContentSearch, cwd: baseCwd })) {
          return false;
        }
      }
    }
  }

  // Reject loopback / local-network / file:// URLs on web fetch / read_url tools
  const urlCheckArgs = mcpCall.isWrapped ? mcpCall.args : rawObj;
  if (URL_READ_TOOLS.has(effectiveToolLower) || /url|web_?fetch|http/i.test(effectiveToolLower)) {
    const urlStr = String(urlCheckArgs?.url || urlCheckArgs?.Url || urlCheckArgs?.uri || payload.detail || '').trim();
    if (!urlStr || UNSAFE_LOCAL_URL_RE.test(urlStr)) return false;
  }

  if (EXPLICIT_READONLY_TOOLS.has(effectiveToolLower)) return true;

  // Allow strictly named read-only MCP / inspection tools with no mutating verbs
  if (/^(?:list|get|read|search|query|find|describe|inspect|fetch|view)[-_][a-z0-9_-]+$/i.test(effectiveToolLower)
    && !/(?:write|edit|create|update|delete|remove|send|post|exec|run|apply|set|put|patch|drop|mutate)/i.test(effectiveToolLower)) {
    return true;
  }

  return false;
}

const VALID_AUDIENCES = new Set(['owner_p2p', 'owner_workspace', 'owner_console', 'external_group']);

function normalizeAudience(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return VALID_AUDIENCES.has(s) ? s : '';
}

/**
 * Pure control-plane audience resolver shared by hub/server.js and unit tests.
 * Prevents unprivileged loopback callers (e.g. MCP delegate_to_agent / curl) from spoofing owner_*
 * or escaping an active external_group taint.
 */
function isOwnerCallerRole(role) {
  const r = String(role || '').trim().toLowerCase();
  return r === 'owner' || r === 'co_owner';
}

function resolveIncomingThreadContext({
  privileged = false,
  body = {},
  existingContext = null,
  hasActiveExternalTurn = false,
  callerContext = null
} = {}) {
  const existing = existingContext && typeof existingContext === 'object' ? existingContext : null;
  const caller = callerContext && typeof callerContext === 'object' ? callerContext : null;
  const bodyAudience = normalizeAudience(body?.chatAudience || body?.audience);
  const bodyOriginChatId = String(body?.originChatId || '').trim();
  const bodyCallerRole = String(body?.callerRole || '').trim();
  const wasTainted = Boolean(existing && (existing.audience === 'external_group' || existing.taintedExternal));

  if (privileged) {
    const audience = wasTainted
      ? 'external_group'
      : (bodyAudience || existing?.audience || 'owner_console');
    const taintedExternal = wasTainted || audience === 'external_group';
    const callerRole = bodyCallerRole || (taintedExternal ? 'granted' : (existing?.callerRole || 'owner'));
    // Option 1: Turn-level Owner authority in collaborative groups requires explicit privileged callerRole='owner'|'co_owner' on THIS turn!
    const ownerVerifiedTurn = taintedExternal
      ? isOwnerCallerRole(bodyCallerRole)
      : isOwnerCallerRole(callerRole);
    return {
      ...(existing || {}),
      audience: taintedExternal ? 'external_group' : audience,
      originChatId: wasTainted
        ? (existing?.originChatId || bodyOriginChatId || '')
        : (bodyOriginChatId || existing?.originChatId || ''),
      callerRole,
      taintedExternal,
      ownerVerifiedTurn
    };
  }

  // Monotonic external_group taint on existing thread for unprivileged callers (never grant ownerVerifiedTurn!)
  if (wasTainted) {
    return {
      ...existing,
      audience: 'external_group',
      taintedExternal: true,
      originChatId: existing.originChatId || bodyOriginChatId || '',
      callerRole: isOwnerCallerRole(existing.callerRole) ? 'delegated_external' : (existing.callerRole || 'delegated_external'),
      ownerVerifiedTurn: false
    };
  }

  // Unprivileged loopback caller (e.g., MCP delegate_to_agent or local curl):
  // Never trust caller-claimed owner_* audience; inherit external_group taint if any external turn is active.
  const callerTainted = Boolean(
    hasActiveExternalTurn
    || caller?.audience === 'external_group'
    || caller?.taintedExternal
  );
  if (callerTainted) {
    return {
      audience: 'external_group',
      originChatId: caller?.originChatId || existing?.originChatId || '',
      callerRole: 'delegated_external',
      taintedExternal: true,
      ownerVerifiedTurn: false
    };
  }

  return {
    audience: existing?.audience || 'owner_console',
    originChatId: existing?.originChatId || '',
    callerRole: existing?.callerRole || 'owner',
    taintedExternal: false,
    ownerVerifiedTurn: false
  };
}

const PERSISTENT_ALLOW_OPT_RE = /(?:always|for_?session|^session$|permanent|forever)/i;
const RESOLVED_TTL_MS = 10 * 60 * 1000;
const RESOLVED_LIMIT = 300;

// ACP option IDs can be opaque. The upstream kind carries the scope even when
// the ID itself does not mention "always".
function isPersistentOption(opt) {
  return PERSISTENT_ALLOW_OPT_RE.test(opt?.id || '') || PERSISTENT_ALLOW_OPT_RE.test(opt?.kind || '');
}

function isRejectOption(opt) {
  return opt?.style === 'danger' || /reject|deny|denied|decline|cancel|abort|\bno\b/i.test(opt?.kind || '')
    || /reject|deny|denied|decline|cancel|abort|\bno\b/i.test(opt?.id || '');
}

function pickPrimaryAllowOption(options = []) {
  if (!Array.isArray(options) || !options.length) return null;
  const singleUseSafe = options.filter(o => o?.id && !isRejectOption(o) && !isPersistentOption(o));
  if (!singleUseSafe.length) return null;
  return (
    singleUseSafe.find(o => o.kind === 'allow_once' || /^(?:allow_once|accept|allow|approved?|yes|turn)$/i.test(o.id))
    || singleUseSafe.find(o => o.style === 'primary')
    || null
  );
}

function pickPrimaryRejectOption(options = []) {
  if (!Array.isArray(options) || !options.length) {
    return { id: 'reject_once', synthetic: true };
  }
  const singleTurnReject = options.filter(o => {
    const id = String(o?.id || '').toLowerCase();
    return !isPersistentOption(o) && !/abort|cancel/.test(id);
  });
  const exact = singleTurnReject.find(o => /^(?:reject_once|decline|denied|deny|reject|no)$/i.test(String(o?.id || '')));
  if (exact) return exact;
  const partial = singleTurnReject.find(o => /reject|decline|denied|deny/i.test(String(o?.id || '')));
  if (partial) return partial;
  const danger = singleTurnReject.find(o => o?.style === 'danger');
  if (danger) return danger;
  const fallbackCancel = options.find(o => !isPersistentOption(o) && /reject|decline|denied|deny|cancel|abort/i.test(String(o?.id || '')));
  return fallbackCancel || { id: 'reject_once', synthetic: true };
}

function canonicalDigestValue(value) {
  if (Array.isArray(value)) return value.map(canonicalDigestValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonicalDigestValue(value[k]);
    return out;
  }
  return value;
}

// Keep only a receipt digest, never the question answers, in the retry cache.
function responseDigest(response) {
  const answers = response.answers && Object.keys(response.answers).sort().map(id => {
    const value = response.answers[id];
    return [id, Array.isArray(value) ? value : [value]];
  });
  return crypto.createHash('sha256').update(JSON.stringify([
    response.optionId || response.decision,
    answers,
    response.autoApproveThread === true,
    canonicalDigestValue(response.content)
  ])).digest('hex');
}

function validAnswers(questions, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return false;
  if (Object.keys(answers).length !== questions.length) return false;
  return questions.every((q, i) => {
    const key = String(q.id || `q${i + 1}`);
    if (!Object.hasOwn(answers, key)) return false;
    const values = Array.isArray(answers[key]) ? answers[key] : [answers[key]];
    return values.length && values.every(v => typeof v === 'string' && v.trim());
  });
}

class InteractiveBroker extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.pending = new Map(); // threadId -> Array<{ requestId, threadId, payload, resolve, createdAt }>
    this.recentlyResolved = new Map(); // requestId -> scoped receipt after a successful connector write
    this.inFlightEvaluations = new Map(); // requestId -> { threadId, resolve, cancelled }
    this.streams = new Map(); // threadId -> { label, thinking, text, tools, activeTurnId, status, updatedAt }
    this.autoApproveThreads = new Set(); // threadId
    this.autoApproveAgents = new Set();  // effective agentId set
    this.defaultTurboAgents = new Set(); // agents configured with approvalLevel=turbo in config.json
    this.autoApproveOverrides = {};      // explicit runtime overrides: { [agentId]: boolean }
    this.agentApprovalLevels = new Map(); // agentId -> 'readonly' | 'ask' | 'turbo' | 'full-auto'
    this.threadContexts = new Map();     // threadId -> { audience, agentId, originChatId, callerRole, taintedExternal, updatedAt }
    this.autoApproveLog = [];            // last 30 auto-approved audit records
    this.autoRejectLog = [];             // last 30 auto-rejected self-heal audit records
    this.blockedCount = 0;               // total interactions blocked by Gate 1 or Gate 2
    this.autoRejectedCount = 0;          // total external_group interactions silently rejected for self-healing
    this.externalOutOfPolicyMode = opts.externalOutOfPolicyMode || 'auto_reject'; // 'auto_reject' | 'ask_owner'
    this.semanticGuard = opts.semanticGuard || new SemanticGuard(opts.semanticGuardOptions || {});
  }

  setExternalOutOfPolicyMode(mode = 'auto_reject') {
    this.externalOutOfPolicyMode = mode === 'ask_owner' ? 'ask_owner' : 'auto_reject';
    return this.externalOutOfPolicyMode;
  }

  recomputeEffectiveAutoApproveAgents() {
    this.autoApproveAgents.clear();
    for (const id of this.defaultTurboAgents) {
      if (this.autoApproveOverrides[id] !== false) {
        this.autoApproveAgents.add(id);
      }
    }
    for (const [id, enabled] of Object.entries(this.autoApproveOverrides)) {
      if (enabled === true) this.autoApproveAgents.add(id);
      else if (enabled === false) this.autoApproveAgents.delete(id);
    }
  }

  loadAutoApproveConfig({ defaultAgents = [], overrides = null, legacyAgents = [] } = {}) {
    this.defaultTurboAgents.clear();
    for (const id of defaultAgents || []) {
      if (id && typeof id === 'string') this.defaultTurboAgents.add(id);
    }
    this.autoApproveOverrides = {};
    if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
      for (const [k, v] of Object.entries(overrides)) {
        if (k && typeof v === 'boolean') this.autoApproveOverrides[k] = v;
      }
    } else if (Array.isArray(legacyAgents)) {
      for (const id of legacyAgents) {
        if (id && typeof id === 'string') this.autoApproveOverrides[id] = true;
      }
    }
    this.recomputeEffectiveAutoApproveAgents();
  }

  setAutoApprove({ threadId = '', agentId = '', enabled = true } = {}) {
    const on = Boolean(enabled);
    if (threadId) {
      const ctx = this.threadContexts.get(threadId);
      const isExt = ctx?.audience === 'external_group' || Boolean(ctx?.taintedExternal);
      if (on && !isExt) this.autoApproveThreads.add(threadId);
      else if (!on) this.autoApproveThreads.delete(threadId);
    }
    if (agentId) {
      this.autoApproveOverrides[agentId] = on;
      this.recomputeEffectiveAutoApproveAgents();
    }
    this.emit('change', {
      type: 'auto_approve_updated',
      threadId: threadId || undefined,
      agentId: agentId || undefined,
      enabled: on
    });
    return this.getAutoApproveStatus();
  }

  loadAutoApproveAgents(agentIds = []) {
    this.loadAutoApproveConfig({ defaultAgents: [], legacyAgents: agentIds });
  }

  setAgentApprovalLevel(agentId, rawLevel = 'turbo') {
    const id = String(agentId || '').trim();
    if (!id) return null;
    const s = String(rawLevel || '').trim().toLowerCase();
    let norm = 'turbo';
    if (s === 'readonly' || s === 'read-only' || s === 'read_only' || s === 'plan') norm = 'readonly';
    else if (s === 'ask' || s === 'manual' || s === 'default' || s === 'strict') norm = 'ask';
    else if (s === 'full-auto' || s === 'full_auto' || s === 'turbo-unsafe' || s === 'unsafe') norm = 'full-auto';
    this.agentApprovalLevels.set(id, norm);
    this.autoApproveOverrides[id] = norm !== 'ask';
    this.recomputeEffectiveAutoApproveAgents();
    this.emit('change', {
      type: 'approval_level_updated',
      agentId: id,
      approvalLevel: norm
    });
    return norm;
  }

  setAgentApprovalLevels(mapObj = {}) {
    if (!mapObj || typeof mapObj !== 'object') return;
    for (const [id, lvl] of Object.entries(mapObj)) {
      if (!id) continue;
      const s = String(lvl || '').trim().toLowerCase();
      let norm = 'turbo';
      if (s === 'readonly' || s === 'read-only' || s === 'read_only' || s === 'plan') norm = 'readonly';
      else if (s === 'ask' || s === 'manual' || s === 'default' || s === 'strict') norm = 'ask';
      else if (s === 'full-auto' || s === 'full_auto' || s === 'turbo-unsafe' || s === 'unsafe') norm = 'full-auto';
      this.agentApprovalLevels.set(id, norm);
      this.autoApproveOverrides[id] = norm !== 'ask';
    }
    this.recomputeEffectiveAutoApproveAgents();
  }

  getAgentApprovalLevel(agentId) {
    if (!agentId) return 'turbo';
    if (this.agentApprovalLevels.has(agentId)) return this.agentApprovalLevels.get(agentId);
    return this.autoApproveAgents.has(agentId) ? 'turbo' : 'ask';
  }

  setThreadContext(threadId, ctx = {}) {
    if (!threadId || !ctx || typeof ctx !== 'object') return null;
    const prev = this.threadContexts.get(threadId) || null;
    const incomingAudience = normalizeAudience(ctx.audience || ctx.chatAudience);
    const wasTainted = Boolean(prev && (prev.audience === 'external_group' || prev.taintedExternal));
    const nowTainted = wasTainted || incomingAudience === 'external_group' || Boolean(ctx.taintedExternal);
    const audience = nowTainted
      ? 'external_group'
      : (incomingAudience || prev?.audience || 'owner_console');

    const parentThreadId = String(ctx.parentThreadId || prev?.parentThreadId || '').trim();
    const stepId = String(ctx.stepId || prev?.stepId || '').trim();
    const internalTriage = ctx.internalTriage === true || prev?.internalTriage === true;
    const internalBot = ctx.internalBot === true || prev?.internalBot === true;
    let threadApprovalLevel = prev?.approvalLevel || '';
    if (!nowTainted && typeof ctx.approvalLevel === 'string') {
      const rawLvl = ctx.approvalLevel.trim().toLowerCase();
      if (!rawLvl) {
        threadApprovalLevel = '';
      } else if (rawLvl === 'readonly' || rawLvl === 'read-only' || rawLvl === 'read_only' || rawLvl === 'plan') {
        threadApprovalLevel = 'readonly';
      } else if (rawLvl === 'ask' || rawLvl === 'manual' || rawLvl === 'default' || rawLvl === 'strict') {
        threadApprovalLevel = 'ask';
      } else if (rawLvl === 'full-auto' || rawLvl === 'full_auto' || rawLvl === 'turbo-unsafe' || rawLvl === 'unsafe') {
        threadApprovalLevel = 'full-auto';
      } else if (rawLvl === 'turbo' || rawLvl === 'guardrailed-turbo' || rawLvl === 'always-proceed' || rawLvl === 'auto') {
        threadApprovalLevel = 'turbo';
      }
    } else if (nowTainted) {
      threadApprovalLevel = '';
    }

    const merged = {
      audience,
      agentId: String(ctx.agentId || prev?.agentId || (String(threadId).includes(':') ? String(threadId).split(':')[0] : '')).trim(),
      originChatId: String(ctx.originChatId || prev?.originChatId || '').trim(),
      callerRole: String(ctx.callerRole || (nowTainted ? 'granted' : (prev?.callerRole || 'owner'))).trim(),
      taintedExternal: nowTainted,
      ownerVerifiedTurn: ctx.ownerVerifiedTurn === true,
      ...(threadApprovalLevel ? { approvalLevel: threadApprovalLevel } : {}),
      ...(parentThreadId ? { parentThreadId } : {}),
      ...(stepId ? { stepId } : {}),
      ...(internalTriage ? { internalTriage: true } : {}),
      ...(internalBot ? { internalBot: true } : {}),
      updatedAt: ctx._preserveUpdatedAt && ctx.updatedAt ? String(ctx.updatedAt) : new Date().toISOString()
    };
    this.threadContexts.set(threadId, merged);

    // If a thread becomes tainted as external_group, strip any thread-level auto-approve grant immediately
    if (nowTainted) {
      this.autoApproveThreads.delete(threadId);
    }

    // Keep memory bounded (cap at 600 entries)
    if (this.threadContexts.size > 600) {
      const entries = Array.from(this.threadContexts.entries())
        .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0))
        .slice(0, 500);
      this.threadContexts = new Map(entries);
    }
    return merged;
  }

  getThreadContext(threadId) {
    return this.threadContexts.get(threadId) || null;
  }

  loadThreadContexts(mapObj = {}) {
    if (!mapObj || typeof mapObj !== 'object') return;
    for (const [tid, ctx] of Object.entries(mapObj)) {
      if (tid && ctx && typeof ctx === 'object') {
        this.setThreadContext(tid, { ...ctx, ownerVerifiedTurn: false, _preserveUpdatedAt: true });
      }
    }
  }

  exportThreadContexts(limit = 500) {
    const entries = Array.from(this.threadContexts.entries())
      .sort((a, b) => Date.parse(b[1].updatedAt || 0) - Date.parse(a[1].updatedAt || 0))
      .slice(0, limit);
    const out = {};
    for (const [tid, ctx] of entries) out[tid] = ctx;
    return out;
  }

  hasActiveExternalGroupTurn() {
    const now = Date.now();
    for (const [tid, st] of this.streams.entries()) {
      if (st && now - (st.updatedAt || 0) > 30 * 60 * 1000) {
        this.streams.delete(tid);
        continue;
      }
      const ctx = this.threadContexts.get(tid);
      if (ctx && (ctx.audience === 'external_group' || ctx.taintedExternal)) {
        return true;
      }
    }
    return false;
  }

  isAutoApproveEnabled(threadId, agentId = '') {
    if (threadId && this.autoApproveThreads.has(threadId)) return true;
    if (agentId && this.autoApproveAgents.has(agentId)) return true;
    return false;
  }

  getAutoApproveStatus() {
    const approvalLevels = {};
    for (const [k, v] of this.agentApprovalLevels.entries()) approvalLevels[k] = v;
    return {
      policyMode: 'guardrailed_turbo',
      guardEngine: '3_layer_semantic_self_heal',
      externalOutOfPolicyMode: this.externalOutOfPolicyMode,
      agents: Array.from(this.autoApproveAgents),
      defaultAgents: Array.from(this.defaultTurboAgents),
      overrides: { ...this.autoApproveOverrides },
      approvalLevels,
      threads: Array.from(this.autoApproveThreads),
      recentCount: this.autoApproveLog.length,
      blockedCount: this.blockedCount,
      autoRejectedCount: this.autoRejectedCount,
      recent: this.autoApproveLog.slice(-5),
      recentRejected: this.autoRejectLog.slice(-5),
      semanticGuard: this.semanticGuard ? this.semanticGuard.getStatus() : null
    };
  }

  _dispatchAutoApprove({ requestId, threadId, inferredAgentId, audience, payload, options, resolveFn, semanticSource = '' }) {
    const allowOpt = pickPrimaryAllowOption(options);
    if (!allowOpt) return false;
    const audit = {
      requestId,
      threadId,
      agentId: inferredAgentId,
      audience,
      title: payload.title || '自动放行权限',
      optionId: allowOpt.id,
      semanticSource: semanticSource || undefined,
      at: new Date().toISOString()
    };
    this.autoApproveLog.push(audit);
    if (this.autoApproveLog.length > 30) this.autoApproveLog.shift();
    queueMicrotask(() => {
      try {
        resolveFn({
          optionId: allowOpt.id,
          decision: allowOpt.id,
          autoApproved: true,
          ...(semanticSource ? { semanticApproved: true, semanticSource } : {})
        });
      } catch {}
    });
    this.emit('change', {
      type: 'interaction_auto_approved',
      ...audit
    });
    return true;
  }

  _dispatchAutoReject({ requestId, threadId, inferredAgentId, audience, payload, options, resolveFn, reason = '', rejectSource = 'policy' }) {
    const rejectOpt = pickPrimaryRejectOption(options);
    this.blockedCount += 1;
    this.autoRejectedCount += 1;
    const audit = {
      requestId,
      threadId,
      agentId: inferredAgentId,
      audience,
      toolName: payload.toolName || undefined,
      title: payload.title || '自动打回越界请求',
      optionId: rejectOpt.id,
      rejectSource,
      reason,
      at: new Date().toISOString()
    };
    this.autoRejectLog.push(audit);
    if (this.autoRejectLog.length > 30) this.autoRejectLog.shift();
    queueMicrotask(() => {
      try {
        if (rejectOpt.synthetic) {
          resolveFn({ cancelled: true, autoRejected: true, reason });
        } else {
          resolveFn({ optionId: rejectOpt.id, decision: rejectOpt.id, autoRejected: true, reason });
        }
      } catch {}
    });
    this.emit('change', {
      type: 'interaction_auto_rejected',
      ...audit
    });
    return requestId;
  }

  _enqueuePendingInteraction({ requestId, threadId, inferredAgentId, audience, isExternalGroup, kind, payload, options, allowAutoApprove, effectiveWarning, policyReason, resolveFn }) {
    if (kind === 'permission' && (effectiveWarning || policyReason)) {
      this.blockedCount += 1;
    }
    const detailText = (effectiveWarning && payload.upstreamSecurityHint && !String(payload.detail || '').includes(payload.upstreamSecurityHint))
      ? `${payload.detail || ''}\nℹ️ 底层提示：${payload.upstreamSecurityHint}`.trim()
      : (payload.detail || '');

    const ctx = this.threadContexts.get(threadId);
    const entry = {
      requestId,
      threadId,
      parentThreadId: ctx?.parentThreadId,
      stepId: ctx?.stepId || payload.stepId,
      payload: {
        requestId,
        interactive: true,
        kind,
        source: payload.source || kind,
        agentId: inferredAgentId,
        agentType: payload.agentType || inferredAgentId,
        audience,
        toolName: payload.toolName || undefined,
        toolSummary: payload.toolSummary || undefined,
        stepId: payload.stepId || undefined,
        allowAutoApprove: allowAutoApprove && !isExternalGroup,
        securityWarning: effectiveWarning,
        policyReason: policyReason || undefined,
        title: payload.title || '等待您的操作确认',
        detail: detailText,
        options,
        questions: Array.isArray(payload.questions) ? payload.questions : undefined,
        createdAt: new Date().toISOString()
      },
      resolve: resolveFn,
      createdAt: Date.now()
    };
    let queue = this.pending.get(threadId);
    if (!queue) {
      queue = [];
      this.pending.set(threadId, queue);
    }
    queue.push(entry);
    this.emit('change', {
      threadId,
      agentId: entry.payload.agentId,
      agentType: entry.payload.agentType,
      audience: entry.payload.audience,
      toolName: entry.payload.toolName,
      toolSummary: entry.payload.toolSummary,
      allowAutoApprove: entry.payload.allowAutoApprove,
      type: 'interaction_registered',
      requestId,
      kind: entry.payload.kind,
      title: entry.payload.title,
      detail: entry.payload.detail,
      questions: entry.payload.questions,
      securityWarning: entry.payload.securityWarning,
      policyReason: entry.payload.policyReason,
      options: entry.payload.options
    });
    return requestId;
  }

  registerInteraction(threadId, payload, resolveFn) {
    const requestId = `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const inferredAgentId = payload.agentId
      || payload.agentType
      || (String(threadId || '').includes(':') ? String(threadId).split(':')[0] : undefined);
    const kind = payload.kind || 'permission';
    const threadCtx = this.threadContexts.get(threadId) || null;
    const unknownFailClosed = !threadCtx && (String(threadId || '').endsWith(':unknown') || this.hasActiveExternalGroupTurn());
    const audience = threadCtx?.audience || (unknownFailClosed ? 'external_group' : 'owner_console');
    const isExternalGroup = audience === 'external_group' || Boolean(threadCtx?.taintedExternal);

    const policyCtx = {
      ...(threadCtx || {}),
      audience,
      taintedExternal: isExternalGroup,
      threadId: String(threadId || ''),
      agentId: inferredAgentId || threadCtx?.agentId || ''
    };

    // Layer 1 (Gate 1): Hard red lines ONLY (generic upstream `upstreamSecurityHint` never blindly vetoes Gate 3!)
    const highRiskHit = kind === 'permission'
      ? detectHighRiskOperation(payload, policyCtx)
      : '';
    const effectiveWarning = payload.securityWarning || highRiskHit || undefined;

    const rawOptions = Array.isArray(payload.options) ? payload.options : undefined;
    const options = (rawOptions && (isExternalGroup || effectiveWarning))
      ? rawOptions.filter(o => !isPersistentOption(o))
      : rawOptions;

    // Gate 0: Explicit questions / user_input / elicitation -> always notify Owner
    if (kind !== 'permission') {
      return this._enqueuePendingInteraction({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        isExternalGroup,
        kind,
        payload,
        options,
        allowAutoApprove: false,
        effectiveWarning,
        policyReason: effectiveWarning || '',
        resolveFn
      });
    }

    const isExternalOwnerTurn = isExternalGroup && Boolean(threadCtx?.ownerVerifiedTurn);
    const threadScopedLevel = !isExternalGroup ? String(threadCtx?.approvalLevel || '').trim() : '';
    const configuredLevel = threadScopedLevel || (inferredAgentId ? (this.agentApprovalLevels.get(inferredAgentId) || '') : '');
    const autoApproveEnabled = payload.allowAutoApprove !== false
      && configuredLevel !== 'ask'
      && (
        threadScopedLevel === 'turbo'
        || threadScopedLevel === 'full-auto'
        || this.isAutoApproveEnabled(threadId, inferredAgentId)
      );
    const shouldAutoRejectExternal = isExternalGroup
      && !isExternalOwnerTurn
      && this.externalOutOfPolicyMode === 'auto_reject'
      && !unknownFailClosed; // `:unknown` unregistered threads stay fail-closed without auto-resolving

    // Explicit Read-Only Sandbox (`approvalLevel === 'readonly'`):
    // Auto-approve safe read-only inspections AND Owner-domain collaborative board/checkpoint/handoff tools;
    // auto-reject any product code write/mutation or side-effect shell command!
    if (configuredLevel === 'readonly' && !isExternalGroup) {
      if (!effectiveWarning && (isReadOnlyOperation(payload, policyCtx) || isOwnerReadonlyCollabMetaAllowed(payload, policyCtx))) {
        const dispatched = this._dispatchAutoApprove({
          requestId,
          threadId,
          inferredAgentId,
          audience,
          payload,
          options,
          resolveFn,
          semanticSource: 'readonly_sandbox_allow'
        });
        if (dispatched) return requestId;
      }
      return this._dispatchAutoReject({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        payload,
        options,
        resolveFn,
        reason: `当前工位设为「只读沙盒」，禁止修改业务代码或执行有副作用命令（${payload.toolName || 'tool'}）；请仅做只读分析、写入 .co_agents/ 协同交接文档，并在最终回复正文中完整输出方案或结论`,
        rejectSource: 'readonly_sandbox_guard'
      });
    }

    // Layer 1 Hit:
    // - For non-Owner external_group turns in `auto_reject` mode, immediately hard-reject back to Agent (0 spam & 0 misclick risk!)
    // - In `full-auto` mode on Owner console, only block catastrophic destruction / credential / Hub control-plane tampering
    // - Otherwise queue approval card for Owner confirmation.
    const isCatastrophicRedline = Boolean(
      effectiveWarning && /(?:高危系统破坏|敏感凭据|控制面核心配置|命令注入|删除根目录|格式化|系统关机|权限提升|sudo|rm\s+-rf|\.ssh|\.aws|state\.json|lark-state\.json)/i.test(effectiveWarning)
    );
    const effectiveGate1Block = Boolean(
      effectiveWarning && (isExternalGroup || configuredLevel !== 'full-auto' || isCatastrophicRedline || payload.securityWarning)
    );
    if (effectiveGate1Block) {
      if (shouldAutoRejectExternal) {
        return this._dispatchAutoReject({
          requestId,
          threadId,
          inferredAgentId,
          audience,
          payload,
          options,
          resolveFn,
          reason: `外部协作群命中安全红线已硬拦截：${effectiveWarning}`,
          rejectSource: 'gate1_hard_redline'
        });
      }
      return this._enqueuePendingInteraction({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        isExternalGroup,
        kind,
        payload,
        options,
        allowAutoApprove: false,
        effectiveWarning,
        policyReason: effectiveWarning,
        resolveFn
      });
    }

    // Owner Fast-Path (<1ms): verified Owner turn with 0 Gate 1 hits -> auto-approve immediately
    if (!isExternalGroup || isExternalOwnerTurn) {
      if (autoApproveEnabled) {
        const dispatched = this._dispatchAutoApprove({
          requestId,
          threadId,
          inferredAgentId,
          audience,
          payload,
          options,
          resolveFn
        });
        if (dispatched) return requestId;
      }
      return this._enqueuePendingInteraction({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        isExternalGroup,
        kind,
        payload,
        options,
        allowAutoApprove: payload.allowAutoApprove !== false,
        effectiveWarning: undefined,
        policyReason: '',
        resolveFn
      });
    }

    // External Group Non-Owner Turn:
    // Step 2a: Deterministic 0ms Read-Only + Scoped Scratchpad Fast-Path
    if (isReadOnlyOperation(payload, policyCtx)) {
      if (autoApproveEnabled) {
        const dispatched = this._dispatchAutoApprove({
          requestId,
          threadId,
          inferredAgentId,
          audience,
          payload,
          options,
          resolveFn,
          semanticSource: 'static_readonly_fastpath'
        });
        if (dispatched) return requestId;
      }
    }

    // If explicitly configured to escalate every non-whitelist action to Owner (or turbo disabled / unknown thread), enqueue
    if (!shouldAutoRejectExternal || !autoApproveEnabled || !this.semanticGuard) {
      return this._enqueuePendingInteraction({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        isExternalGroup: true,
        kind,
        payload,
        options,
        allowAutoApprove: false,
        effectiveWarning: undefined,
        policyReason: '外部群写操作或有副作用命令需主人私聊确认（A1 护栏）',
        resolveFn
      });
    }

    // Step 2b: Layer-2 Local AI Semantic Security Guard + Skeleton Self-Learning Cache + Self-Heal Auto-Reject
    const evalRecord = { threadId, resolve: resolveFn, cancelled: false };
    this.inFlightEvaluations.set(requestId, evalRecord);
    const allowedScratchDirs = getAllowedScratchDirs(threadId, policyCtx);

    Promise.resolve(
      this.semanticGuard.evaluate(payload, policyCtx, {
        allowedScratchDirs,
        normalizePath: normalizePathForPolicy,
        isReadOnlySegment: isReadOnlyShellSegment
      })
    ).then(verdictObj => {
      this.inFlightEvaluations.delete(requestId);
      if (evalRecord.cancelled) return;

      const verdict = verdictObj?.verdict || 'REJECT_SELF_HEAL';
      const reason = verdictObj?.reason || '外部协作群安全围栏拦截：请改用只读查询或写入当前会话 scratch 目录';

      if (verdict === 'ALLOW') {
        const ok = this._dispatchAutoApprove({
          requestId,
          threadId,
          inferredAgentId,
          audience,
          payload,
          options,
          resolveFn,
          semanticSource: verdictObj?.source || 'semantic_guard'
        });
        if (ok) return;
      }

      if (verdict === 'ASK_OWNER') {
        this._enqueuePendingInteraction({
          requestId,
          threadId,
          inferredAgentId,
          audience,
          isExternalGroup: true,
          kind,
          payload,
          options,
          allowAutoApprove: false,
          effectiveWarning: undefined,
          policyReason: `AI 语义安全官请求主人拍板：${reason}`,
          resolveFn
        });
        return;
      }

      // Default: REJECT_SELF_HEAL -> auto-decline back to Agent for self-healing (0 Owner spam!)
      this._dispatchAutoReject({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        payload,
        options,
        resolveFn,
        reason,
        rejectSource: verdictObj?.source || 'semantic_self_heal'
      });
    }).catch(() => {
      this.inFlightEvaluations.delete(requestId);
      if (evalRecord.cancelled) return;
      this._dispatchAutoReject({
        requestId,
        threadId,
        inferredAgentId,
        audience,
        payload,
        options,
        resolveFn,
        reason: '外部协作群未识别操作已自动打回自愈：请改用只读查询或写入当前会话 scratch 目录',
        rejectSource: 'semantic_guard_error'
      });
    });

    return requestId;
  }

  getInteraction(threadId) {
    const queue = this.pending.get(threadId);
    return (queue && queue.length > 0) ? queue[0].payload : null;
  }

  getAllInteractions() {
    const out = [];
    for (const queue of this.pending.values()) {
      for (const entry of queue) {
        out.push({ threadId: entry.threadId, ...entry.payload });
      }
    }
    return out;
  }

  /**
   * Build the unified "Needs you" priority inbox across single-agent approvals,
   * desktop IDE prompts/questions, collab Decision Gates, circuit-broken steps, and pending Worktree merges.
   */
  getNeedsYouQueue({ collabThreads = [], threads = [] } = {}) {
    const items = [];
    const seenKeys = new Set();
    const seenThreads = new Set();

    // 1. Live interactive broker requests (highest priority: permissions & questions)
    const { resolveCollabParentForChild } = require('./office-consolidator');
    for (const inter of this.getAllInteractions()) {
      const parentMatch = resolveCollabParentForChild(inter.threadId, collabThreads, this);
      const parentThread = parentMatch?.thread || null;
      const parentStep = parentMatch?.step || null;
      const effectiveThreadId = parentThread ? parentThread.id : inter.threadId;
      const key = `inter:${inter.threadId}:${inter.requestId}`;
      seenKeys.add(key);
      seenThreads.add(inter.threadId);
      seenThreads.add(effectiveThreadId);
      items.push({
        id: inter.requestId,
        threadId: effectiveThreadId,
        ...(parentThread ? {
          childThreadId: inter.threadId,
          threadTitle: parentThread.title || parentThread.id
        } : {}),
        agentId: parentStep?.agentId || inter.agentId || '',
        audience: inter.audience || undefined,
        stepId: parentStep?.id || inter.stepId || null,
        ...(parentStep ? {
          stepLabel: parentStep.title || parentStep.label || parentStep.id
        } : {}),
        kind: inter.kind || 'permission',
        priority: inter.securityWarning ? 0 : (inter.kind === 'question' ? 1 : 2),
        title: inter.title,
        detail: inter.detail,
        questions: Array.isArray(inter.questions) ? inter.questions : undefined,
        securityWarning: inter.securityWarning || null,
        policyReason: inter.policyReason || null,
        allowAutoApprove: inter.allowAutoApprove !== false,
        options: inter.options || null,
        interactive: true,
        createdAt: inter.createdAt,
        actionType: 'respond'
      });
    }

    // 2. Desktop IDE native sessions waiting on user input / approval (e.g. Antigravity ask_question)
    for (const t of threads || []) {
      if (!t || t.type === 'collab' || t.status !== 'waiting' || !t.waitingAction) continue;
      if (seenThreads.has(t.id)) continue;
      const wa = t.waitingAction;
      if (wa.interactive) continue;
      seenThreads.add(t.id);
      const stepTag = (wa.stepIndex !== undefined && wa.stepIndex !== null)
        ? String(wa.stepIndex)
        : String(wa.title || wa.kind || 'wait').slice(0, 24);
      const waitKey = `desktop:${t.id}:${stepTag}`;
      if (seenKeys.has(waitKey)) continue;
      seenKeys.add(waitKey);
      items.push({
        id: waitKey,
        threadId: t.id,
        threadTitle: t.title || t.id,
        agentId: Array.isArray(t.agentIds) ? (t.agentIds[0] || '') : '',
        kind: wa.kind === 'ask_user' ? 'question' : 'permission',
        priority: wa.kind === 'ask_user' ? 1 : 2,
        title: wa.title || '桌面端会话等待确认',
        detail: wa.detail || '',
        questions: Array.isArray(wa.questions) ? wa.questions : undefined,
        interactive: false,
        source: wa.source || 'desktop',
        createdAt: t.updatedAt || new Date().toISOString(),
        actionType: 'desktop_prompt'
      });
    }

    // 3. Collab thread Decision Gates, circuit-broken steps & ready Worktree merges
    for (const t of collabThreads || []) {
      if (!t || t.cancelled) continue;
      for (const s of t.steps || []) {
        if (!s || s.state === 'terminated' || s.state === 'abandoned' || s.state === 'skipped') continue;
        if (s.state === 'blocked' && s.decisionGate && s.decisionGate.status === 'pending') {
          const g = s.decisionGate;
          items.push({
            id: g.gateId,
            threadId: t.id,
            threadTitle: t.title,
            stepId: s.id,
            stepLabel: s.title || s.label,
            kind: 'decision_gate',
            priority: 1,
            title: `决策门禁 · ${s.title || s.label}`,
            detail: g.question,
            options: Array.isArray(g.options) && g.options.length
              ? g.options.map((opt, idx) => (typeof opt === 'string' ? { id: opt, label: opt, style: idx === 0 ? 'primary' : 'secondary' } : opt))
              : [
                  { id: 'approve', label: '同意继续', style: 'primary' },
                  { id: 'reject', label: '拒绝/跳过', style: 'danger' }
                ],
            createdAt: g.createdAt || t.updatedAt,
            actionType: 'resolve_gate'
          });
        } else if (s.state === 'failed' && s.circuitBroken) {
          items.push({
            id: `cb_${t.id}_${s.id}`,
            threadId: t.id,
            threadTitle: t.title,
            stepId: s.id,
            stepLabel: s.title || s.label,
            agentId: s.agentId || '',
            kind: 'circuit_broken',
            priority: 2,
            title: `已熔断（失败 ${s.attempts || 3} 次）· ${s.title || s.label}`,
            detail: s.error || '连续失败触发自动熔断，需人工排查后重置或切换 Agent。',
            createdAt: s.finishedAt || t.updatedAt,
            actionType: 'reopen'
          });
        } else if (s.state === 'failed' && (s.reviewRejected || (s.kind === 'review' && s.verdict === 'CHANGES_REQUESTED'))) {
          items.push({
            id: `rv_${t.id}_${s.id}`,
            threadId: t.id,
            threadTitle: t.title,
            stepId: s.id,
            stepLabel: s.title || s.label,
            agentId: s.agentId || '',
            kind: 'review_rejected',
            priority: 2,
            title: `审查验收未通过 · ${s.title || s.label}`,
            detail: s.error || '独立审查结论为需打回修改（CHANGES_REQUESTED），可打回上游修复或人工批准放行。',
            createdAt: s.finishedAt || t.updatedAt,
            actionType: 'review_rework',
            availableActions: ['approve_review', 'review_rework', 'reopen']
          });
        } else if (s.worktree?.mode === 'worktree' && s.worktree.hasChanges && !s.worktree.merged && !s.worktree.discarded && s.state === 'done') {
          items.push({
            id: `wt_${t.id}_${s.id}`,
            threadId: t.id,
            threadTitle: t.title,
            stepId: s.id,
            stepLabel: s.title || s.label,
            kind: 'merge_ready',
            priority: 3,
            title: `待审查/合并分支 · ${s.worktree.branch}`,
            detail: `改动 ${s.worktree.changedCount} 个文件：${(s.worktree.changedFiles || []).slice(0, 5).join(', ')}`,
            createdAt: s.finishedAt || t.updatedAt,
            actionType: 'review_or_merge'
          });
        }
      }
    }

    items.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    });
    return items;
  }

  respond(threadId, response = {}) {
    if (!threadId || typeof threadId !== 'string' || !response || typeof response !== 'object' || Array.isArray(response)) {
      return { ok: false, error: '交互请求无效' };
    }
    const { requestId, childThreadId, stepId, optionId, decision, answers, autoApproveThread } = response;
    if ([requestId, childThreadId, stepId, optionId, decision].some(id =>
      id !== undefined && (typeof id !== 'string' || !id.trim()))
      || (optionId && decision && optionId !== decision)
      || (autoApproveThread !== undefined && typeof autoApproveThread !== 'boolean')
      || response.cancelled || response.autoApproved || response.autoRejected) {
      return { ok: false, error: '交互参数无效或相互冲突' };
    }

    const now = Date.now();
    for (const [id, rec] of this.recentlyResolved) {
      if (now - rec.at >= RESOLVED_TTL_MS) this.recentlyResolved.delete(id);
    }
    const receipt = this.recentlyResolved.get(requestId);
    let entry = receipt;
    if (!requestId) {
      // Legacy direct calls only. Never guess among parallel requests or children.
      const local = this.pending.get(threadId);
      if (local?.length !== 1 || childThreadId || response._childThreadIds) {
        return { ok: false, error: '请指定具体的交互请求 requestId' };
      }
      entry = local[0];
    } else if (!entry) {
      for (const queue of this.pending.values()) {
        entry = queue.find(e => e.requestId === requestId);
        if (entry) break;
      }
    }

    // Resolve by request first, even when another request is queued on the parent.
    // An arbitrary collab-* prefix or JSON _childThreadIds is not proof of ownership.
    const unavailable = { ok: false, error: '交互请求已过期或与当前任务不匹配，请刷新查看最新状态' };
    if (!entry) return unavailable;
    const targetThreadId = entry.threadId;
    const ctx = this.threadContexts.get(targetThreadId);
    const routes = require('./office-consolidator').getTrustedChildRoutes(response._childThreadIds, threadId);
    const parent = entry.parentThreadId || ctx?.parentThreadId || (routes?.has(targetThreadId) ? threadId : '');
    const step = entry.stepId || ctx?.stepId || routes?.get(targetThreadId);
    if ((targetThreadId !== threadId && (parent !== threadId || (ctx?.parentThreadId && ctx.parentThreadId !== threadId)))
      || (childThreadId && childThreadId !== targetThreadId)
      || (stepId && stepId !== step)) return unavailable;

    if (receipt) {
      return receipt.digest === responseDigest(response)
        ? { ...receipt.result, alreadyResolved: true }
        : { ok: false, error: '该请求已按其他选择处理，请刷新查看最新状态' };
    }
    if (entry.resolving) return { ok: false, error: '该请求正在处理中，请稍候' };

    const { payload } = entry;
    const choice = optionId || decision;
    const isExternal = payload.audience === 'external_group' || ctx?.audience === 'external_group' || ctx?.taintedExternal;
    const reply = { requestId: entry.requestId };
    let grantAuto = false;
    if (payload.questions?.length) {
      if (choice || autoApproveThread || !validAnswers(payload.questions, answers)) {
        return { ok: false, error: '请按当前提问逐项填写答复' };
      }
      reply.answers = answers;
    } else {
      const selected = choice && payload.options?.find(o => o?.id === choice);
      if (!selected || answers !== undefined
        || ((isExternal || payload.securityWarning) && isPersistentOption(selected))) {
        return { ok: false, error: '当前请求不支持该选项，请刷新后重新选择' };
      }
      reply.optionId = reply.decision = choice;
      if (payload.source === 'codex_mcp_elicitation' && response.content !== undefined) reply.content = response.content;
      grantAuto = autoApproveThread === true && payload.kind === 'permission' && payload.allowAutoApprove
        && !payload.securityWarning && !isExternal && pickPrimaryAllowOption(payload.options)?.id === choice;
      reply.autoApproveThread = grantAuto;
    }

    const digest = responseDigest(response);
    // Connector callbacks synchronously write to the agent. Keep the exact queue
    // position on failure and exclude re-entrant respond/clear while writing.
    entry.resolving = true;
    try {
      entry.resolve(reply);
    } catch (err) {
      if (entry.cancelled) {
        this.emit('change', { threadId: targetThreadId, type: 'interaction_cleared', requestId: entry.requestId });
      }
      return { ok: false, error: err?.message || String(err) };
    } finally {
      entry.resolving = false;
    }
    const queue = this.pending.get(targetThreadId);
    const idx = queue?.indexOf(entry) ?? -1;
    if (idx !== -1) {
      queue.splice(idx, 1);
      if (!queue.length) this.pending.delete(targetThreadId);
    }
    if (grantAuto && !entry.cancelled) {
      const current = this.threadContexts.get(targetThreadId);
      if (!current?.taintedExternal && current?.audience !== 'external_group') this.autoApproveThreads.add(targetThreadId);
    }
    const result = {
      ok: true,
      threadId: targetThreadId,
      requestId: entry.requestId,
      autoApprovedThread: this.autoApproveThreads.has(targetThreadId)
    };
    this.recentlyResolved.set(entry.requestId, {
      threadId: targetThreadId, parentThreadId: parent, stepId: step, at: Date.now(), digest, result
    });
    if (this.recentlyResolved.size > RESOLVED_LIMIT) {
      this.recentlyResolved.delete(this.recentlyResolved.keys().next().value);
    }
    this.emit('change', {
      threadId: targetThreadId,
      ...(targetThreadId !== threadId ? { parentThreadId: threadId } : {}),
      type: 'interaction_resolved',
      requestId: entry.requestId,
      autoApprovedThread: Boolean(grantAuto && result.autoApprovedThread)
    });
    return { ...result };
  }

  clearInteraction(threadId, reason = 'cancelled', requestId = '') {
    let clearedInFlight = false;
    for (const [rid, rec] of this.inFlightEvaluations.entries()) {
      if (rec.threadId === threadId && (!requestId || rid === requestId)) {
        rec.cancelled = true;
        this.inFlightEvaluations.delete(rid);
        try { rec.resolve({ cancelled: true, reason }); } catch {}
        clearedInFlight = true;
      }
    }
    const queue = this.pending.get(threadId);
    if (!queue || queue.length === 0) return clearedInFlight;
    const clearing = queue.filter(e => !requestId || e.requestId === requestId);
    if (!clearing.length) return clearedInFlight;
    const remaining = requestId ? queue.filter(e => e.requestId !== requestId) : [];
    if (remaining.length) this.pending.set(threadId, remaining);
    else this.pending.delete(threadId);
    for (const entry of clearing) {
      // A synchronous close inside the connector write must not deliver twice
      // or put a cancelled request back in the queue if the write throws.
      if (entry.resolving) {
        entry.cancelled = true;
        continue;
      }
      try { entry.resolve({ cancelled: true, reason }); } catch {}
      this.emit('change', { threadId, type: 'interaction_cleared', requestId: entry.requestId });
    }
    return true;
  }

  startStream(threadId, initial = {}) {
    const state = {
      label: initial.label || '正在执行…',
      thinking: '',
      text: '',
      tools: [],
      activeTurnId: initial.activeTurnId || null,
      status: 'running',
      updatedAt: Date.now()
    };
    this.streams.set(threadId, state);
    this.emit('change', { threadId, type: 'stream_start' });
    return state;
  }

  updateStream(threadId, patch) {
    let state = this.streams.get(threadId);
    if (!state) state = this.startStream(threadId);
    if (typeof patch === 'function') {
      patch(state);
    } else if (patch && typeof patch === 'object') {
      Object.assign(state, patch);
    }
    state.updatedAt = Date.now();
    this.emit('change', { threadId, type: 'stream_update' });
    return state;
  }

  getStream(threadId) {
    const s = this.streams.get(threadId);
    if (!s) return null;
    if (Date.now() - s.updatedAt > 30 * 60 * 1000) {
      this.streams.delete(threadId);
      return null;
    }
    return {
      label: s.label || '正在执行…',
      thinking: s.thinking ? s.thinking.slice(-2000) : undefined,
      text: s.text ? s.text.slice(-3000) : undefined,
      tools: s.tools.slice(-10),
      activeTurnId: s.activeTurnId || undefined,
      interactive: true
    };
  }

  endStream(threadId) {
    if (this.streams.has(threadId)) {
      this.streams.delete(threadId);
      this.emit('change', { threadId, type: 'stream_end' });
    }
  }

  isStreaming(threadId) {
    return this.streams.has(threadId);
  }
}

const brokerInstance = new InteractiveBroker();
brokerInstance.InteractiveBroker = InteractiveBroker;
brokerInstance.detectHighRiskCommand = detectHighRiskCommand;
brokerInstance.detectHighRiskOperation = detectHighRiskOperation;
brokerInstance.isReadOnlyOperation = isReadOnlyOperation;
brokerInstance.isReadOnlyShellCommand = isReadOnlyShellCommand;
brokerInstance.normalizePathForPolicy = normalizePathForPolicy;
brokerInstance.resolveIncomingThreadContext = resolveIncomingThreadContext;
brokerInstance.extractSessionIdFromThreadId = extractSessionIdFromThreadId;
brokerInstance.getAllowedScratchDirs = getAllowedScratchDirs;
brokerInstance.analyzePythonScriptSafety = analyzePythonScriptSafety;
brokerInstance.resolveAccessibleWorkdir = resolveAccessibleWorkdir;
brokerInstance.pickPrimaryAllowOption = pickPrimaryAllowOption;
brokerInstance.pickPrimaryRejectOption = pickPrimaryRejectOption;
module.exports = brokerInstance;
