'use strict';

/**
 * DeepSeek Harness (DSH) ACP Dialect (adapted from stablyai/orca dsh-acp-launch-spec.ts & dsh-dialect.ts)
 * - Launches official `dsh --profile acp` for full-duplex streaming & remote permission approvals
 * - Handles DSH-specific session error patterns & rate-limit detection
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DSH_ERROR_PREFIX = /^DSH(?: ACP)? error:\s*/i;
const DSH_AUTH_PATTERN = /(?:unauthorized|authentication required|not logged in|invalid api key|token expired)/i;
const DSH_QUOTA_PATTERN = /(?:rate limit|quota exceeded|insufficient balance|too many requests|429)/i;

function findDshBinary() {
  const home = os.homedir();
  const candidates = [
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    path.join(home, 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
    path.join(home, '.local', 'bin', 'dsh'),
    '/usr/local/bin/dsh'
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return '';
}

function expandHome(p, homeDir = os.homedir()) {
  const raw = String(p || '').trim();
  if (!raw || raw === '~') return homeDir;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.resolve(homeDir, raw.slice(2));
  }
  return path.resolve(raw);
}

/**
 * Extract top-level YAML list blocks (`agent-default-model` & `llm-pi-ai`) from
 * DeepSeek Harness Desktop's `cordis.patch.yml` so `acp` / `headless` profiles
 * automatically inherit the user's real configured providers & default model
 * (instead of failing on unconfigured `deepseek-official`).
 */
function extractDesktopProviderOverlay(desktopPatchContent, profileName = 'acp') {
  const raw = String(desktopPatchContent || '');
  if (!raw.trim()) return '';
  const blocks = [];
  let cur = [];
  for (const line of raw.split('\n')) {
    if (/^- /.test(line)) {
      if (cur.length) blocks.push(cur.join('\n'));
      cur = [line];
    } else if (cur.length) {
      cur.push(line);
    }
  }
  if (cur.length) blocks.push(cur.join('\n'));

  const kept = blocks.filter(b => /^- id:\s*['"]?(agent-default-model|llm-pi-ai)['"]?\b/.test(b));
  if (!kept.length) return '';

  if (profileName === 'acp') {
    const defaultBlock = kept.find(b => /^- id:\s*['"]?agent-default-model['"]?\b/.test(b)) || '';
    const providerM = defaultBlock.match(/^\s+provider:\s*['"]?([^\s'"#]+)['"]?/m);
    const modelM = defaultBlock.match(/^\s+model:\s*['"]?([^\s'"#]+)['"]?/m);
    if (providerM && modelM) {
      kept.push([
        '- id: acp',
        '  name: "@deepseek-ai/dsh-acp"',
        '  config:',
        `    provider: ${providerM[1]}`,
        `    model: ${modelM[1]}`
      ].join('\n'));
    }
  }

  return `${kept.join('\n')}\n`;
}

function buildDshProviderPatchArgs(profileName = 'acp', { dshHome, outDir } = {}) {
  try {
    const root = dshHome || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
    const profilePatch = path.join(root, 'profiles', profileName, 'cordis.patch.yml');
    // Respect explicit user overrides if they already configured provider/model in this profile
    if (fs.existsSync(profilePatch)) {
      const own = fs.readFileSync(profilePatch, 'utf8');
      if (/^- id:\s*['"]?(agent-default-model|llm-pi-ai|acp)['"]?\b/m.test(own)) {
        return [];
      }
    }
    const desktopPatch = path.join(root, 'profiles', 'desktop', 'cordis.patch.yml');
    if (!fs.existsSync(desktopPatch)) return [];

    const overlay = extractDesktopProviderOverlay(fs.readFileSync(desktopPatch, 'utf8'), profileName);
    if (!overlay) return [];

    const targetDir = outDir || path.join(__dirname, '..', '..', 'data');
    fs.mkdirSync(targetDir, { recursive: true });
    const overlayPath = path.join(targetDir, `dsh-${profileName}-provider-overlay.yml`);
    let existing = '';
    try { existing = fs.readFileSync(overlayPath, 'utf8'); } catch {}
    if (existing !== overlay) {
      fs.writeFileSync(overlayPath, overlay, { mode: 0o600 });
    }
    return ['--patch', overlayPath];
  } catch {
    return [];
  }
}

function errorWords(rpcError) {
  return [
    rpcError?.message,
    typeof rpcError?.data === 'string' ? rpcError.data : JSON.stringify(rpcError?.data || '')
  ].filter(Boolean).join(': ');
}

function formatError(rpcError) {
  const raw = errorWords(rpcError).replace(DSH_ERROR_PREFIX, '').trim();
  if (DSH_AUTH_PATTERN.test(raw)) {
    return `DeepSeek Harness 未登录或凭据已失效：${raw}`;
  }
  return raw || 'DeepSeek Harness ACP 调用失败';
}

function classifyError(rpcError, nowMs = Date.now()) {
  const words = errorWords(rpcError);
  if (DSH_QUOTA_PATTERN.test(words)) {
    return { stopReason: 'rate_limit', resetsAt: nowMs + 60 * 1000 };
  }
  if (DSH_AUTH_PATTERN.test(words)) {
    return { stopReason: 'auth_required' };
  }
  return null;
}

function parseQuotaNotice(text, nowMs = Date.now()) {
  const s = String(text || '').trim();
  if (!s || s.length > 1024) return null;
  if (!s.includes('\n') && DSH_QUOTA_PATTERN.test(s)) {
    return { stopReason: 'rate_limit', resetsAt: nowMs + 60 * 1000 };
  }
  return null;
}

module.exports = {
  findDshBinary,
  expandHome,
  extractDesktopProviderOverlay,
  buildDshProviderPatchArgs,
  dialect: {
    resumePreference: 'resume',
    supportsImagePrompt: false,
    formatError,
    classifyError,
    parseQuotaNotice,
    sessionInOtherFolder: err => /session cwd does not match/i.test(String(err?.message || '')),
    reopenRefusedKeepSession: err => /session is already active/i.test(String(err?.message || '')),
    sessionLost: err => /unknown session:|session not found/i.test(String(err?.message || ''))
  }
};
