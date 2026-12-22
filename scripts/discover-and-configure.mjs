#!/usr/bin/env node
'use strict';

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_DIR = path.resolve(__dirname, '..');
const HOME = os.homedir();

const argv = process.argv.slice(2);
const args = new Set(argv);
const DRY_RUN = args.has('--dry-run');
const NO_LAUNCHD = args.has('--no-launchd') || args.has('--no-daemon');
const ENABLE_LAN = args.has('--lan');
const JSON_OUT = args.has('--json');

function getArgValue(flag, fallback) {
  const idx = argv.indexOf(flag);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) {
    return argv[idx + 1];
  }
  return fallback;
}

const explicitWorkspace = getArgValue('--workspace', '');
const explicitPort = getArgValue('--port', '');
const explicitConfigPath = getArgValue('--config', '');

export const AUTO_DISCOVERED_PATH_FIELDS = Object.freeze([
  'binary',
  'appPath',
  'cliPath',
  'codexHome',
  'brainDir',
  'sessionsDir',
  'dataDir',
  'projectsDir'
]);

export const AUTO_DISCOVERED_FIELDS = Object.freeze([
  'enabled',
  'type',
  ...AUTO_DISCOVERED_PATH_FIELDS
]);

const AUTO_DISCOVERED_FIELD_SET = new Set(AUTO_DISCOVERED_FIELDS);
const AUTO_DISCOVERED_PATH_FIELD_SET = new Set(AUTO_DISCOVERED_PATH_FIELDS);

function exists(p) {
  try { return Boolean(p && fs.existsSync(p)); } catch { return false; }
}

function isFile(p) {
  try { return Boolean(p && fs.statSync(p).isFile()); } catch { return false; }
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function which(cmd) {
  try {
    return execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function firstExisting(candidates, checkFn = exists) {
  for (const p of candidates) {
    if (checkFn(p)) return p;
  }
  return '';
}

function loadExistingConfig(configPath) {
  try {
    if (!exists(configPath)) return null;
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return null;
  }
}

export function discoverClaudeBinary({
  home = HOME,
  whichFn = which,
  isFileFn = isFile,
  readdirFn = safeReaddir
} = {}) {
  const stdBinary = firstExisting([
    whichFn('claude'),
    path.join(home, '.local', 'bin', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude'
  ], isFileFn);
  if (stdBinary) return stdBinary;

  for (const appName of ['Claude']) {
    const verRoot = path.join(home, 'Library', 'Application Support', appName, 'claude-code');
    const versions = readdirFn(verRoot).slice().sort().reverse();
    for (const ver of versions) {
      const vDir = path.join(verRoot, ver);
      const directBin = path.join(vDir, 'claude.app', 'Contents', 'MacOS', 'claude');
      if (isFileFn(directBin)) return directBin;
      for (const hashDir of readdirFn(vDir).slice().sort().reverse()) {
        const hashedBin = path.join(vDir, hashDir, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (isFileFn(hashedBin)) return hashedBin;
      }
    }
  }

  return '';
}

function discoverLarkCli() {
  const cliPath = firstExisting([
    which('lark-cli'),
    path.join(HOME, '.local', 'bin', 'lark-cli'),
    '/opt/homebrew/bin/lark-cli',
    '/usr/local/bin/lark-cli'
  ]);
  let loggedIn = false;
  if (cliPath) {
    try {
      const out = execFileSync(cliPath, ['auth', 'status'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      loggedIn = /logged|authenticated|user|token/i.test(out) && !/not logged|unauthenticated/i.test(out);
    } catch {
      loggedIn = false;
    }
  }
  return { cliPath, loggedIn };
}

function discoverDshBinary(dshApp, {
  home = HOME,
  existsFn = exists,
  whichFn = which,
  execFileSyncFn = execFileSync
} = {}) {
  const candidates = [
    dshApp ? path.join(dshApp, 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh') : '',
    '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    path.join(home, 'Applications', 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
    whichFn('dsh'),
    path.join(home, '.local', 'bin', 'dsh'),
    '/opt/homebrew/bin/dsh',
    '/usr/local/bin/dsh'
  ];
  const binary = firstExisting(candidates, existsFn);
  let supportsAcp = false;
  if (binary) {
    try {
      const help = execFileSyncFn(binary, ['--help'], {
        encoding: 'utf8',
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      supportsAcp = /--profile|acp/i.test(help);
    } catch (err) {
      const text = `${err?.stdout || ''}${err?.stderr || ''}`;
      supportsAcp = /--profile|acp/i.test(text);
    }
  }
  return { binary, supportsAcp };
}

export function discoverAgents(defaultWorkspace, deps = {}) {
  const home = deps.home || HOME;
  const existsFn = deps.existsFn || exists;
  const isFileFn = deps.isFileFn || (deps.existsFn ? deps.existsFn : isFile);
  const whichFn = deps.whichFn || which;
  const readdirFn = deps.readdirFn || safeReaddir;
  const execFileSyncFn = deps.execFileSyncFn || execFileSync;

  const codexBin = firstExisting([
    whichFn('codex'),
    path.join(home, '.local', 'bin', 'codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex'
  ], isFileFn);
  const codexHome = path.join(home, '.codex');
  const hasCodexPersonal = existsFn(codexBin) && existsFn(codexHome);

  const workerHome = path.join(home, '.codex-worker');
  const hasCodexWorker = existsFn(codexBin) && existsFn(workerHome);

  const agyApp = firstExisting([
    '/Applications/Antigravity.app',
    path.join(home, 'Applications', 'Antigravity.app')
  ], existsFn);
  const agyBrain = path.join(home, '.gemini', 'antigravity', 'brain');
  const agyCli = firstExisting([
    whichFn('agy'),
    path.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy'
  ], isFileFn);
  const hasAgy = existsFn(agyApp) || existsFn(agyBrain) || existsFn(agyCli);

  const dshApp = firstExisting([
    '/Applications/DeepSeek Harness.app',
    path.join(home, 'Applications', 'DeepSeek Harness.app')
  ], existsFn);
  const dshCli = discoverDshBinary(dshApp, { home, existsFn: isFileFn, whichFn, execFileSyncFn });
  const dshSessions = path.join(home, '.dsh', 'sessions');
  const dshData = path.join(home, 'Library', 'Application Support', '@deepseek-ai', 'dsh-desktop');
  const hasDsh = existsFn(dshApp) || existsFn(dshSessions) || existsFn(dshCli.binary);

  const claudeApp = firstExisting([
    '/Applications/Claude.app',
    path.join(home, 'Applications', 'Claude.app')
  ], existsFn);
  const claudeCli = discoverClaudeBinary({ home, whichFn, isFileFn, readdirFn });
  const hasClaude = Boolean(claudeCli);

  const doubaoApp = firstExisting([
    '/Applications/DoubaoWork.app',
    path.join(home, 'Applications', 'DoubaoWork.app')
  ], existsFn);
  const doubaoData = path.join(home, 'Library', 'Application Support', 'DoubaoWork');
  const hasDoubao = existsFn(doubaoApp) || existsFn(doubaoData);

  const wbApp = firstExisting([
    '/Applications/WorkBuddy AI.app',
    path.join(home, 'Applications', 'WorkBuddy AI.app')
  ], existsFn);
  const wbCli = wbApp
    ? path.join(wbApp, 'Contents', 'Resources', 'app.asar.unpacked', 'cli', 'dist', 'codebuddy-lite-wb.mjs')
    : '/Applications/WorkBuddy AI.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs';
  const wbProjects = path.join(home, '.workbuddy-ai', 'projects');
  const hasWb = existsFn(wbApp) || existsFn(wbProjects);

  const traeCnApp = firstExisting([
    '/Applications/Trae CN.app',
    path.join(home, 'Applications', 'Trae CN.app')
  ], existsFn);
  const traeCnData = path.join(home, 'Library', 'Application Support', 'Trae CN');
  const hasTraeCn = existsFn(traeCnApp) || existsFn(traeCnData);

  const agents = [
    {
      id: 'codex-worker',
      name: 'Codex Worker',
      sub: 'Isolated',
      avatar: 'CW',
      tint: '#1E293B',
      type: 'codex',
      binary: codexBin || path.join(home, '.local', 'bin', 'codex'),
      codexHome: workerHome,
      enabled: hasCodexWorker
    },
    {
      id: 'codex-personal',
      name: 'Codex',
      sub: '个人GPT',
      avatar: 'CX',
      tint: '#273449',
      type: 'codex',
      binary: codexBin || path.join(home, '.local', 'bin', 'codex'),
      codexHome,
      appPath: '/Applications/ChatGPT.app',
      enabled: hasCodexPersonal
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      sub: 'IDE',
      avatar: 'AG',
      tint: '#18181B',
      type: 'antigravity',
      brainDir: agyBrain,
      appPath: agyApp || '/Applications/Antigravity.app',
      defaultWorkspace,
      enabled: hasAgy
    },
    {
      id: 'dsh',
      name: 'DeepSeek',
      sub: 'Harness',
      avatar: 'DS',
      tint: '#334155',
      type: 'dsh',
      ...(dshCli.binary ? { binary: dshCli.binary } : {}),
      sessionsDir: dshSessions,
      dataDir: dshData,
      appPath: dshApp || '/Applications/DeepSeek Harness.app',
      enabled: hasDsh
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      sub: '并行开发',
      avatar: 'CC',
      tint: '#2B5B84',
      type: 'claude-code',
      ...(claudeCli ? { binary: claudeCli } : {}),
      appPath: claudeApp || '/Applications/Claude.app',
      enabled: hasClaude
    },
    {
      id: 'doubaowork',
      name: '豆包工作',
      sub: '桌面',
      avatar: '豆',
      tint: '#3F4B5E',
      type: 'doubaowork',
      cdpPort: 9222,
      dataDir: doubaoData,
      appPath: doubaoApp || '/Applications/DoubaoWork.app',
      enabled: hasDoubao
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      sub: '桌面',
      avatar: 'WB',
      tint: '#2D3748',
      type: 'workbuddy',
      cliPath: wbCli,
      projectsDir: wbProjects,
      appPath: wbApp || '/Applications/WorkBuddy AI.app',
      enabled: hasWb
    },
    {
      id: 'trae',
      name: 'Trae CN',
      sub: 'IDE',
      avatar: 'TR',
      tint: '#475569',
      type: 'desktop',
      dataDir: traeCnData,
      appPath: traeCnApp || '/Applications/Trae CN.app',
      enabled: hasTraeCn
    }
  ];

  const tiers = {
    antigravity: 'T1',
    'codex-personal': 'T1',
    dsh: 'T2',
    'claude-code': 'T3',
    'codex-worker': 'T3'
  };
  const withV2Defaults = agents.map(agent => ({
    ...agent,
    tier: agent.tier || tiers[agent.id] || 'AUX',
    approvalLevel: agent.approvalLevel || 'turbo',
    ...(agent.id === 'antigravity' ? { isCommander: true } : {}),
    ...(agent.id === 'dsh' ? { quotaProtected: agent.quotaProtected !== false } : {}),
    ...(tiers[agent.id] ? {} : { warRoomEnabled: false })
  }));

  return { agents: withV2Defaults, agyCli, dshCli, claudeCli };
}

function resolveExplicitOverride(prevAgent, field) {
  if (!prevAgent || typeof prevAgent !== 'object') {
    return { explicit: false, value: undefined };
  }
  if (field === 'enabled' && prevAgent.disabledByUser === true) {
    return { explicit: true, value: false };
  }
  const overrides = prevAgent.userOverrides;
  if (Array.isArray(overrides) && overrides.includes(field)) {
    if (Object.prototype.hasOwnProperty.call(prevAgent, field)) {
      return { explicit: true, value: prevAgent[field] };
    }
    return { explicit: false, value: undefined };
  }
  if (overrides && typeof overrides === 'object' && Object.prototype.hasOwnProperty.call(overrides, field)) {
    const raw = overrides[field];
    if (field === 'enabled') {
      if (typeof raw === 'boolean') return { explicit: true, value: raw };
      return { explicit: false, value: undefined };
    }
    if (raw === true) {
      return Object.prototype.hasOwnProperty.call(prevAgent, field)
        ? { explicit: true, value: prevAgent[field] }
        : { explicit: false, value: undefined };
    }
    if (raw === false || raw === null || raw === undefined) {
      return { explicit: false, value: undefined };
    }
    return { explicit: true, value: raw };
  }
  return { explicit: false, value: undefined };
}

/**
 * Merge a freshly discovered agent entry with an existing saved agent entry.
 *
 * - User preference fields (name, sub, avatar, tint, tier, approvalLevel, defaultModel,
 *   maxConcurrentSessions, quotaProtected, warRoomEnabled, cdpPort, custom keys, etc.)
 *   are always preserved from `prevAgent`.
 * - Auto-discovered machine fields (enabled, type, binary, appPath, cliPath, codexHome,
 *   brainDir, sessionsDir, dataDir, projectsDir) refresh from `discoveredAgent` on every run
 *   UNLESS the user explicitly declared them via `userOverrides` (or `disabledByUser: true`).
 */
export function mergeAgentConfig(discoveredAgent, prevAgent, { existsFn = exists, workspaceExplicit = false } = {}) {
  if (!prevAgent || typeof prevAgent !== 'object') {
    return { ...discoveredAgent };
  }

  const merged = { ...discoveredAgent };

  // 1. Preserve all user preference & custom fields from prevAgent (everything outside auto-discovered fields)
  for (const [key, value] of Object.entries(prevAgent)) {
    if (AUTO_DISCOVERED_FIELD_SET.has(key)) continue;
    if (key === 'defaultWorkspace' && workspaceExplicit && discoveredAgent.defaultWorkspace) continue;
    merged[key] = value;
  }

  // 2. Apply explicit user overrides for auto-discovered path/type fields
  let explicitInstalledPathExists = false;
  for (const field of ['type', ...AUTO_DISCOVERED_PATH_FIELDS]) {
    const override = resolveExplicitOverride(prevAgent, field);
    if (override.explicit) {
      if (override.value === undefined) {
        delete merged[field];
      } else {
        merged[field] = override.value;
        const isExecutableField = field === 'binary' || field === 'cliPath';
        const isAppEnableField = field === 'appPath' && !['claude-code', 'codex'].includes(merged.type);
        if ((isExecutableField || isAppEnableField) && typeof override.value === 'string' && existsFn(override.value)) {
          explicitInstalledPathExists = true;
        }
      }
    } else if (AUTO_DISCOVERED_PATH_FIELD_SET.has(field) && !Object.prototype.hasOwnProperty.call(discoveredAgent, field)) {
      delete merged[field];
    }
  }

  // 3. Determine enabled state: explicit user override wins; otherwise reflect live discovery
  //    (plus an explicitly pinned executable/app path that exists on disk).
  const enabledOverride = resolveExplicitOverride(prevAgent, 'enabled');
  if (enabledOverride.explicit) {
    merged.enabled = Boolean(enabledOverride.value);
  } else {
    merged.enabled = Boolean(discoveredAgent.enabled || explicitInstalledPathExists);
  }

  return merged;
}

export function mergeAgents(discoveredAgents, prevAgents, options = {}) {
  const previousMap = new Map(
    (Array.isArray(prevAgents) ? prevAgents : [])
      .filter(agent => agent && typeof agent.id === 'string')
      .map(agent => [agent.id, agent])
  );
  const discoveredIds = new Set(discoveredAgents.map(agent => agent.id));
  const merged = discoveredAgents.map(agent =>
    mergeAgentConfig(agent, previousMap.get(agent.id), options)
  );
  for (const [id, agent] of previousMap) {
    if (!discoveredIds.has(id)) merged.push(agent);
  }
  return merged;
}

export function buildSquads(agents) {
  const enabledIds = new Set(agents.filter(a => a.enabled).map(a => a.id));
  const primaryCoder = enabledIds.has('codex-worker')
    ? 'codex-worker'
    : (enabledIds.has('codex-personal') ? 'codex-personal' : null);
  const bulkCoder = enabledIds.has('claude-code') ? 'claude-code' : primaryCoder;
  const reviewer = enabledIds.has('dsh')
    ? 'dsh'
    : (enabledIds.has('antigravity') ? 'antigravity' : (enabledIds.has('workbuddy') ? 'workbuddy' : null));

  const rawSquads = [
    {
      id: 'squad-warroom-l3',
      name: 'Full DAG Parallel Fleet',
      desc: 'Commander decomposes -> Parallel Git Worktree agents -> Cross-model review',
      mode: 'dag',
      useWorktree: true,
      agentIds: ['antigravity', 'codex-personal', 'claude-code', 'codex-worker', 'dsh', 'workbuddy']
    },
    {
      id: 'squad-build-review',
      name: 'Build + Heterogeneous Review',
      desc: 'One agent implements, another runs automated cross-model Code Review loop',
      mode: 'review',
      useWorktree: true,
      agentIds: [bulkCoder || 'antigravity', reviewer].filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
    },
    {
      id: 'squad-t3-dual',
      name: 'Dual Parallel Workers',
      desc: 'Commander decomposes; Claude Code + Codex Worker run concurrently',
      mode: 'dag',
      useWorktree: true,
      agentIds: ['antigravity', 'claude-code', 'codex-worker']
    },
    {
      id: 'squad-brainstorm',
      name: 'Multi-Model Brainstorm',
      desc: 'Multiple agents propose solutions concurrently and synthesize',
      mode: 'parallel',
      useWorktree: false,
      agentIds: ['antigravity', 'codex-worker', 'codex-personal', 'claude-code', 'dsh', 'workbuddy']
    }
  ];

  return rawSquads
    .map(s => ({ ...s, agentIds: Array.from(new Set(s.agentIds.filter(id => enabledIds.has(id)))) }))
    .filter(s => s.agentIds.length >= 2);
}

function installDshBridgePlugin(hasDsh) {
  if (!hasDsh) return { installed: false, reason: 'DSH 未安装' };
  const profileDir = path.join(HOME, '.dsh', 'profiles', 'desktop');
  if (!exists(profileDir)) {
    return { installed: false, reason: '未找到 ~/.dsh/profiles/desktop（首次打开 DeepSeek Harness 桌面端后自动生成）' };
  }
  const srcDir = path.join(REPO_DIR, 'plugins', 'dsh-co-agents-bridge');
  if (!exists(srcDir)) {
    return { installed: false, reason: '桥接插件源码目录不存在' };
  }
  const destDir = path.join(profileDir, 'node_modules', 'dsh-co-agents-bridge');
  if (DRY_RUN) {
    return { installed: true, dryRun: true, destDir };
  }
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(srcDir, destDir, { recursive: true });
  return { installed: true, destDir };
}

function renderHubPlist({ port, workspace }) {
  const nodeBin = process.execPath;
  const pathEnv = Array.from(new Set([
    path.dirname(nodeBin),
    path.join(HOME, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin'
  ])).join(':');

  const logDir = path.join(REPO_DIR, 'hub', 'data');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.coagents.hub</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string>
    <string>-i</string>
    <string>${nodeBin}</string>
    <string>${path.join(REPO_DIR, 'hub', 'server.js')}</string>
  </array>
  <key>WorkingDirectory</key><string>${path.join(REPO_DIR, 'hub')}</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${pathEnv}</string>
    <key>HOME</key><string>${HOME}</string>
    <key>CO_AGENTS_PORT</key><string>${port}</string>
    <key>CO_AGENTS_WORKSPACE</key><string>${workspace}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${path.join(logDir, 'hub.out.log')}</string>
  <key>StandardErrorPath</key><string>${path.join(logDir, 'hub.err.log')}</string>
</dict></plist>
`;
}

export function mergeConfig({
  prevConfig = null,
  discovered,
  lark = { cliPath: '', loggedIn: false },
  port = 3210,
  workspace,
  home = HOME,
  workspaceExplicit = false,
  existsFn = exists
}) {
  const agents = mergeAgents(discovered.agents, prevConfig?.agents, {
    existsFn,
    workspaceExplicit
  });
  const enabledAgents = agents.filter(a => a.enabled);
  const generatedSquads = buildSquads(agents);
  const squads = Array.isArray(prevConfig?.squads) && prevConfig.squads.length
    ? prevConfig.squads
    : generatedSquads;

  const prevLark = prevConfig?.lark && typeof prevConfig.lark === 'object' ? prevConfig.lark : {};
  const prevHibernation = prevConfig?.hibernation && typeof prevConfig.hibernation === 'object'
    ? prevConfig.hibernation
    : { enabled: true, idleMinutes: 30 };
  const prevWarRoom = prevConfig?.warRoom && typeof prevConfig.warRoom === 'object'
    ? prevConfig.warRoom
    : {};
  const prevCommanderStillEnabled = prevWarRoom.commanderAgentId
    && enabledAgents.some(agent => agent.id === prevWarRoom.commanderAgentId);
  const commanderAgentId = (prevCommanderStillEnabled ? prevWarRoom.commanderAgentId : '')
    || (enabledAgents.some(agent => agent.id === 'antigravity') ? 'antigravity' : enabledAgents[0]?.id)
    || prevWarRoom.commanderAgentId
    || 'antigravity';

  const larkEnabledOverride = resolveExplicitOverride(prevLark, 'enabled');
  const larkCliOverride = resolveExplicitOverride(prevLark, 'cliPath');
  const resolvedLarkCli = larkCliOverride.explicit && typeof larkCliOverride.value === 'string'
    ? larkCliOverride.value
    : (lark.cliPath || prevLark.cliPath || path.join(home, '.local', 'bin', 'lark-cli'));
  const resolvedLarkEnabled = larkEnabledOverride.explicit
    ? Boolean(larkEnabledOverride.value)
    : Boolean(lark.cliPath && lark.loggedIn);

  return {
    port,
    host: ENABLE_LAN ? '0.0.0.0' : (prevConfig?.host || '127.0.0.1'),
    defaultWorkspace: workspace,
    requireAuthOnRemote: prevConfig?.requireAuthOnRemote !== false,
    webPush: prevConfig?.webPush || { enabled: true },
    telegram: prevConfig?.telegram || { enabled: false, botToken: '', ownerChatId: '', mirrorWebTasks: true },
    warRoom: {
      commanderAgentId,
      autoTriage: prevWarRoom.autoTriage !== false,
      autoProjectMatch: prevWarRoom.autoProjectMatch !== false,
      autoWorktreeOnConflict: prevWarRoom.autoWorktreeOnConflict !== false,
      protectDshQuota: prevWarRoom.protectDshQuota !== false,
      larkPrimaryProfile: prevWarRoom.larkPrimaryProfile || 'co-antigravity',
      larkBotName: prevWarRoom.larkBotName || 'Co_Agents 助手',
      larkMirrorWebTasks: prevWarRoom.larkMirrorWebTasks !== false,
      triageTimeoutMs: Number(prevWarRoom.triageTimeoutMs) || 9000,
      ...prevWarRoom,
      commanderAgentId
    },
    hibernation: {
      enabled: prevHibernation.enabled !== false,
      idleMinutes: Number(prevHibernation.idleMinutes) || 30
    },
    lark: {
      ...prevLark,
      enabled: resolvedLarkEnabled,
      cliPath: resolvedLarkCli,
      botName: prevLark.botName || 'Co_Agents 助手'
    },
    agents,
    squads
  };
}

function main() {
  const configPath = explicitConfigPath
    ? path.resolve(explicitConfigPath)
    : path.join(REPO_DIR, 'hub', 'config.json');
  const dataDir = path.join(path.dirname(configPath), 'data');
  const prevConfig = loadExistingConfig(configPath);

  const PORT = Number(explicitPort || process.env.CO_AGENTS_PORT || prevConfig?.port || '3210') || 3210;
  const workspaceExplicit = Boolean(explicitWorkspace || process.env.CO_AGENTS_WORKSPACE);
  const WORKSPACE = path.resolve(
    explicitWorkspace
      || process.env.CO_AGENTS_WORKSPACE
      || prevConfig?.defaultWorkspace
      || path.join(HOME, 'Desktop')
  );

  const lark = discoverLarkCli();
  const discovered = discoverAgents(WORKSPACE);
  const { agyCli, dshCli, claudeCli } = discovered;
  const config = mergeConfig({
    prevConfig,
    discovered,
    lark,
    port: PORT,
    workspace: WORKSPACE,
    home: HOME,
    workspaceExplicit
  });
  const { agents, squads } = config;
  const enabledAgents = agents.filter(a => a.enabled);

  const nodeParts = process.versions.node.split('.').map(Number);
  const nodeSupportsZstd = nodeParts[0] > 22 || (nodeParts[0] === 22 && nodeParts[1] >= 15);

  const summary = {
    nodeVersion: process.version,
    nodePath: process.execPath,
    nodeSupportsZstd,
    port: PORT,
    workspace: WORKSPACE,
    agyCli: agyCli || null,
    dshCli: dshCli.binary ? dshCli : null,
    claudeCli: claudeCli || null,
    lark,
    enabledAgentCount: enabledAgents.length,
    totalAgentCount: agents.length,
    enabledAgentIds: enabledAgents.map(a => a.id),
    squadCount: squads.length,
    configPath,
    mcpServerPath: path.join(REPO_DIR, 'hub', 'mcp-server.js'),
    dryRun: DRY_RUN
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log('\n=== Co_Agents 本机环境自动检测结果 ===');
    console.log(`Node.js:     ${process.version} (${process.execPath})${nodeSupportsZstd ? '' : '  [提示: 推荐 Node 22.15+/24 以原生支持 zstd & 云端构建]'}`);
    console.log(`默认工作区:  ${WORKSPACE}`);
    console.log(`监听端口:    ${PORT}`);
    console.log(`agy CLI:     ${agyCli ? `${agyCli} (支持原生 ACP 双向审批)` : '未检测到（Antigravity 将降级为基础模式）'}`);
    console.log(`dsh CLI:     ${dshCli.binary ? `${dshCli.binary} (${dshCli.supportsAcp ? '支持原生 ACP 双向审批' : '基础 Headless 模式'})` : '未检测到'}`);
    console.log(`Claude CLI:  ${claudeCli || '未检测到（未安装标准 CLI 或桌面版内置 Claude Code）'}`);
    console.log(`lark-cli:    ${lark.cliPath ? `${lark.cliPath} (${lark.loggedIn ? '已登录' : '未登录'})` : '未检测到（不影响本地与局域网模式）'}`);
    console.log(`安全休眠:    已开启（空闲 ${config.hibernation.idleMinutes} 分钟自动释放无活跃任务进程）`);
    console.log(`\n检测到 ${enabledAgents.length} / ${agents.length} 个本机 Agent：`);
    for (const a of agents) {
      console.log(`  ${a.enabled ? '[✓]' : '[ ]'} ${a.name} (${a.sub})`);
    }
    if (squads.length) {
      console.log(`\n自动装配 ${squads.length} 个多 Agent 协作小队：`);
      for (const s of squads) {
        console.log(`  • ${s.name} [${s.mode}]: ${s.agentIds.join(' + ')}`);
      }
    } else if (enabledAgents.length === 0) {
      console.log('\n[提示] 暂未检测到已安装的桌面 Agent。你仍可先启动工作台，后续安装 Codex/Antigravity/DSH/WorkBuddy 后再运行 ./setup.sh 即可自动接入。');
    }
  }

  if (DRY_RUN) {
    if (!JSON_OUT) {
      console.log('\n[DRY-RUN] 预览模式：未写入 hub/config.json、未同步插件、未修改 launchd。');
      console.log(`[DRY-RUN] 目标配置路径: ${configPath}`);
    }
    return;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  if (!JSON_OUT) console.log(`\n[✓] 已生成配置: ${configPath}`);

  const dshRes = installDshBridgePlugin(agents.some(a => a.id === 'dsh' && a.enabled));
  if (dshRes.installed && !JSON_OUT) {
    console.log(`[✓] 已同步 DeepSeek Harness 桌面桥接插件: ${dshRes.destDir}`);
  }

  if (!NO_LAUNCHD && process.platform === 'darwin') {
    const launchAgentsDir = path.join(HOME, 'Library', 'LaunchAgents');
    fs.mkdirSync(launchAgentsDir, { recursive: true });
    const plistPath = path.join(launchAgentsDir, 'com.coagents.hub.plist');
    fs.writeFileSync(plistPath, renderHubPlist({ port: PORT, workspace: WORKSPACE }), 'utf8');
    const uid = process.getuid();
    try { execFileSync('launchctl', ['bootout', `gui/${uid}/com.coagents.hub`], { stdio: 'ignore' }); } catch {}
    execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
    execFileSync('launchctl', ['kickstart', '-k', `gui/${uid}/com.coagents.hub`], { stdio: 'inherit' });
    if (!JSON_OUT) console.log(`[✓] Registered macOS 24h daemon: ${plistPath}`);
  } else if (!NO_LAUNCHD && process.platform === 'linux') {
    const systemdDir = path.join(HOME, '.config', 'systemd', 'user');
    fs.mkdirSync(systemdDir, { recursive: true });
    const unitPath = path.join(systemdDir, 'co-agents-hub.service');
    const unitContent = [
      '[Unit]',
      'Description=Co_Agents Local Multi-Agent Control Hub',
      'After=network.target',
      '',
      '[Service]',
      'Type=simple',
      `WorkingDirectory=${path.join(REPO_DIR, 'hub')}`,
      `Environment=CO_AGENTS_PORT=${PORT}`,
      `Environment=CO_AGENTS_WORKSPACE=${WORKSPACE}`,
      `ExecStart=${process.execPath} ${path.join(REPO_DIR, 'hub', 'server.js')}`,
      'Restart=always',
      'RestartSec=3',
      '',
      '[Install]',
      'WantedBy=default.target',
      ''
    ].join('\n');
    fs.writeFileSync(unitPath, unitContent, 'utf8');
    try {
      execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
      execFileSync('systemctl', ['--user', 'enable', '--now', 'co-agents-hub.service'], { stdio: 'ignore' });
      if (!JSON_OUT) console.log(`[✓] Registered Linux systemd user service: ${unitPath}`);
    } catch {
      if (!JSON_OUT) console.log(`[i] Wrote systemd unit ${unitPath} (run: systemctl --user enable --now co-agents-hub)`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
