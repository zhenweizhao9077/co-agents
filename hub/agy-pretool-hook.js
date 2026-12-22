#!/usr/bin/env node
'use strict';

/**
 * Antigravity Native PreToolUse Hook (Owner Desktop / Standalone CLI)
 * -------------------------------------------------------------------------
 * Scope & Threat Model Separation:
 * - Inside Hub-managed Feishu ACP child processes (`CO_AGENTS_ACP_MANAGED=1`),
 *   emits `{}` immediately so 100% of requests flow through Hub's 3-layer
 *   InteractiveBroker + SemanticGuard (strict external_group isolation).
 * - In Antigravity Desktop (100% Owner sitting at the keyboard), NEVER applies
 *   paranoid external-group workspace/config/read filters (so developing Co_Agents,
 *   reading local session history / lark-cli profiles, running `python3 -c`,
 *   `curl | python3 -c`, or cleaning single temp files `rm -f ./_tmp_*` produces
 *   ZERO popups).
 * - Prompts ONLY on true catastrophic / irreversible host destruction or root
 *   SSH/AWS private-key reads (<2ms, 0 false positives).
 */

const os = require('os');
const path = require('path');

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
  process.exit(0);
}

if (require.main !== module) {
  module.exports = {
    detectDesktopCatastrophicAction,
    isSafeEphemeralTarget,
    normalizeDesktopPath
  };
  return;
}

if (process.env.CO_AGENTS_ACP_MANAGED === '1') {
  emit({});
}

const HOME_DIR = os.homedir();
const ROOT_CREDENTIAL_DIRS = [
  path.join(HOME_DIR, '.ssh'),
  path.join(HOME_DIR, '.aws'),
  path.join(HOME_DIR, '.gnupg')
];

function normalizeDesktopPath(rawPath, cwd = process.cwd()) {
  let s = String(rawPath || '').trim().replace(/^["']|["']$/g, '');
  if (!s) return '';
  s = s.replace(/^\$\{HOME\}(?=\/|$)/, HOME_DIR).replace(/^\$HOME(?=\/|$)/, HOME_DIR);
  if (s === '~') return HOME_DIR;
  if (s.startsWith('~/')) s = path.join(HOME_DIR, s.slice(2));
  return path.resolve(cwd || process.cwd(), s);
}

function isSafeEphemeralTarget(target, cwd) {
  const norm = normalizeDesktopPath(target, cwd);
  if (!norm) return false;
  if (norm.startsWith('/tmp/') || norm.startsWith('/private/tmp/') || norm.startsWith('/var/folders/') || norm.startsWith('/private/var/folders/')) {
    return true;
  }
  if (/\/\.gemini\/antigravity(?:-acp)?\/brain\/[A-Za-z0-9._-]+\/scratch(?:\/|$)/.test(norm)) {
    return true;
  }
  return false;
}

function detectDesktopCatastrophicAction({ toolName, rawCommand, targetPaths, cwd }) {
  // 1. Root OS private keys (~/.ssh, ~/.aws, ~/.gnupg)
  for (const p of targetPaths) {
    const norm = normalizeDesktopPath(p, cwd);
    for (const credDir of ROOT_CREDENTIAL_DIRS) {
      if (norm === credDir || norm.startsWith(credDir + path.sep)) {
        return { decision: 'force_ask', reason: `检测到访问系统级根密钥目录 (${path.basename(credDir)})` };
      }
    }
  }

  const cmd = String(rawCommand || '').replace(/\\\r?\n/g, ' ').trim();
  if (!cmd) return null;

  if (/(?:^|[\s"'/])\.(?:ssh|aws|gnupg)(?:\/|\b)/.test(cmd)) {
    return { decision: 'force_ask', reason: '检测到命令访问系统级根密钥目录 (.ssh/.aws/.gnupg)' };
  }

  // 2. Session wipe / privilege escalation / disk & power destruction
  if (/\bagy\s+conversations?\s+clean\b/i.test(cmd)) {
    return { decision: 'force_ask', reason: '检测到清空 Antigravity 全部历史会话命令 (agy conversations clean)' };
  }
  if (/(?:^|[;&|(\s])sudo\s+/.test(cmd)) {
    return { decision: 'ask', reason: '检测到系统提权命令 (sudo)' };
  }
  if (/(?:^|[;&|(\s])(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|shutdown|reboot)(?=\s|$)/.test(cmd)) {
    return { decision: 'force_ask', reason: '检测到高危磁盘或系统关机重启命令' };
  }

  // 3. Destructive Git history rewrite / working-tree wipe
  if (/\bgit\s+(?:push\s+(?:--force(?:-with-lease)?|-f)\b|reset\s+--hard\b|clean\s+-[a-zA-Z]*f)/i.test(cmd)) {
    return { decision: 'ask', reason: '检测到不可逆 Git 强推或工作区清空操作 (force push / reset --hard / clean -f)' };
  }

  // 4. Bare remote script execution (`curl | sh`, `curl | python3` without `-c`)
  if (/\b(?:curl|wget)\b[^|\n]+\|\s*(?:sh|bash|zsh|(?:python\d?|node)(?!\s+-(?:c|e)\b))\b/i.test(cmd)) {
    return { decision: 'force_ask', reason: '检测到远程下载脚本直接管道执行' };
  }

  // 5. Recursive directory deletion (`rm -r` / `rm -rf` outside `/tmp` & `scratch/`)
  //    Single-file temp cleanups like `rm -f ./_tmp_preview.jpg` are allowed silently!
  const rmSegRe = /(?:^|[;&|(\s])rm\s+([^;&|\n]+)/g;
  let m;
  while ((m = rmSegRe.exec(cmd)) !== null) {
    const tokens = m[1].trim().split(/\s+/).filter(Boolean);
    const hasRecursive = tokens.some(t => (t.startsWith('-') && !t.startsWith('--') && /[rR]/.test(t)) || t === '--recursive');
    if (!hasRecursive) continue;
    const targets = tokens.filter(t => !t.startsWith('-'));
    if (targets.length > 0 && targets.every(t => isSafeEphemeralTarget(t, cwd))) {
      continue;
    }
    return { decision: 'ask', reason: '检测到递归删除非临时目录 (rm -r / rm -rf)' };
  }

  return null;
}

let rawStdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  rawStdin += chunk;
  if (rawStdin.length > 512 * 1024) {
    process.stdin.destroy();
  }
});
process.stdin.on('end', handleInput);
process.stdin.on('close', handleInput);

let handled = false;
function handleInput() {
  if (handled) return;
  handled = true;
  try {
    if (!rawStdin.trim()) return emit({});
    const input = JSON.parse(rawStdin);
    const tc = input?.toolCall || {};
    const toolName = String(tc.name || '').trim();
    if (!toolName) return emit({ decision: 'allow' });

    const args = (tc.args && typeof tc.args === 'object') ? tc.args : {};
    const cwd = String(args.Cwd || args.WorkingDirectory || args.cwd || input.cwd || process.cwd()).trim();
    const cmdVal = args.CommandLine ?? args.command ?? args.cmd ?? '';
    const rawCommand = Array.isArray(cmdVal) ? cmdVal.join(' ') : String(cmdVal || '').trim();

    const targetPaths = [];
    const addPath = v => {
      if (typeof v === 'string' && v.trim() && !targetPaths.includes(v.trim())) {
        targetPaths.push(v.trim());
      }
    };
    for (const k of ['Path', 'TargetFile', 'AbsolutePath', 'path', 'file', 'filePath', 'file_path', 'target', 'dest', 'destination']) {
      addPath(args[k]);
    }
    if (Array.isArray(args.paths)) args.paths.forEach(addPath);
    if (Array.isArray(args.files)) args.files.forEach(addPath);

    const hit = detectDesktopCatastrophicAction({ toolName, rawCommand, targetPaths, cwd });
    if (!hit) {
      return emit({ decision: 'allow' });
    }
    return emit({
      decision: hit.decision,
      reason: `Co_Agents 红线保护：${hit.reason}`
    });
  } catch {
    return emit({});
  }
}
