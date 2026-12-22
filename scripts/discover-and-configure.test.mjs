'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  discoverAgents,
  discoverClaudeBinary,
  mergeAgentConfig,
  mergeAgents,
  mergeConfig
} from './discover-and-configure.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SCRIPT_PATH = path.join(__dirname, 'discover-and-configure.mjs');

function makeVirtualFs(initialEntries = {}) {
  const files = new Set();
  const dirs = new Set();

  function addDir(p) {
    let cur = path.resolve(p);
    while (cur && !dirs.has(cur)) {
      dirs.add(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  function addFile(p) {
    const resolved = path.resolve(p);
    files.add(resolved);
    addDir(path.dirname(resolved));
  }

  for (const [p, kind] of Object.entries(initialEntries)) {
    if (kind === 'dir') addDir(p);
    else addFile(p);
  }

  return {
    files,
    dirs,
    addFile,
    addDir,
    existsFn: p => Boolean(p && (files.has(path.resolve(p)) || dirs.has(path.resolve(p)))),
    isFileFn: p => Boolean(p && files.has(path.resolve(p))),
    readdirFn: dir => {
      const target = path.resolve(dir);
      const names = new Set();
      for (const entry of [...files, ...dirs]) {
        if (entry !== target && path.dirname(entry) === target) {
          names.add(path.basename(entry));
        }
      }
      return Array.from(names);
    }
  };
}

test('newly installed agent flips enabled from false to true, updates binary path, and preserves customizations', () => {
  const home = '/Users/demo';
  const vfs = makeVirtualFs({
    '/opt/homebrew/bin/claude': 'file',
    '/opt/homebrew/bin/codex': 'file',
    '/Users/demo/.codex': 'dir'
  });

  const discovered = discoverAgents('/Users/demo/Workspace', {
    home,
    existsFn: vfs.existsFn,
    isFileFn: vfs.isFileFn,
    readdirFn: vfs.readdirFn,
    whichFn: cmd => (cmd === 'claude' ? '/opt/homebrew/bin/claude' : ''),
    execFileSyncFn: () => ''
  });

  const prevConfig = {
    port: 3210,
    defaultWorkspace: '/Users/demo/Workspace',
    agents: [
      {
        id: 'claude-code',
        name: 'My Claude Code',
        sub: 'Custom Label',
        tint: '#123456',
        type: 'desktop',
        tier: 'T1',
        approvalLevel: 'ask',
        defaultModel: 'deepseek-chat',
        maxConcurrentSessions: 2,
        binary: '/Users/demo/.local/bin/claude',
        enabled: false
      },
      {
        id: 'codex-personal',
        name: 'Personal Codex',
        approvalLevel: 'readonly',
        binary: '/Users/demo/.local/bin/codex',
        enabled: false
      }
    ]
  };

  const merged = mergeConfig({
    prevConfig,
    discovered,
    workspace: '/Users/demo/Workspace',
    home,
    existsFn: vfs.existsFn
  });

  const claude = merged.agents.find(a => a.id === 'claude-code');
  assert.equal(claude.enabled, true, 'newly installed claude-code must become enabled');
  assert.equal(claude.binary, '/opt/homebrew/bin/claude', 'binary must update to newly discovered path');
  assert.equal(claude.type, 'claude-code', 'connector type must upgrade to discovered type');
  assert.equal(claude.name, 'My Claude Code', 'custom name must be preserved');
  assert.equal(claude.sub, 'Custom Label', 'custom subtitle must be preserved');
  assert.equal(claude.tint, '#123456', 'custom tint must be preserved');
  assert.equal(claude.tier, 'T1', 'custom tier must be preserved');
  assert.equal(claude.approvalLevel, 'ask', 'custom approvalLevel must be preserved');
  assert.equal(claude.defaultModel, 'deepseek-chat', 'custom defaultModel must be preserved');
  assert.equal(claude.maxConcurrentSessions, 2, 'custom concurrency must be preserved');

  const codex = merged.agents.find(a => a.id === 'codex-personal');
  assert.equal(codex.enabled, true, 'newly installed codex-personal must become enabled');
  assert.equal(codex.binary, '/opt/homebrew/bin/codex', 'codex binary must update to discovered path');
  assert.equal(codex.name, 'Personal Codex', 'custom codex name must be preserved');
  assert.equal(codex.approvalLevel, 'readonly', 'custom codex approvalLevel must be preserved');
});

test('uninstalled agent flips enabled from true to false, clears stale optional binary, and retains user preferences', () => {
  const home = '/Users/demo';
  // Leftover ~/.claude config dir alone without any executable binary must not keep claude-code enabled
  const vfs = makeVirtualFs({
    '/Users/demo/.claude': 'dir',
    '/Applications/Antigravity.app': 'dir'
  });

  const discovered = discoverAgents('/Users/demo/Workspace', {
    home,
    existsFn: vfs.existsFn,
    isFileFn: vfs.isFileFn,
    readdirFn: vfs.readdirFn,
    whichFn: () => '',
    execFileSyncFn: () => ''
  });

  const prevConfig = {
    port: 3210,
    warRoom: { commanderAgentId: 'claude-code' },
    agents: [
      {
        id: 'claude-code',
        name: 'Team Claude',
        approvalLevel: 'ask',
        tier: 'T3',
        binary: '/opt/homebrew/bin/claude',
        enabled: true
      },
      {
        id: 'dsh',
        name: 'My DSH',
        approvalLevel: 'readonly',
        binary: '/usr/local/bin/dsh',
        enabled: true
      },
      {
        id: 'codex-personal',
        name: 'Codex',
        binary: '/opt/homebrew/bin/codex',
        enabled: true
      }
    ]
  };

  const merged = mergeConfig({
    prevConfig,
    discovered,
    workspace: '/Users/demo/Workspace',
    home,
    existsFn: vfs.existsFn
  });

  const claude = merged.agents.find(a => a.id === 'claude-code');
  assert.equal(claude.enabled, false, 'uninstalled claude-code must become disabled');
  assert.equal('binary' in claude, false, 'stale optional binary path must be removed after uninstall');
  assert.equal(claude.name, 'Team Claude', 'user customization must be retained across uninstall');
  assert.equal(claude.approvalLevel, 'ask');

  const dsh = merged.agents.find(a => a.id === 'dsh');
  assert.equal(dsh.enabled, false, 'uninstalled dsh must become disabled');
  assert.equal('binary' in dsh, false, 'stale dsh binary path must be removed after uninstall');
  assert.equal(dsh.name, 'My DSH');

  const codex = merged.agents.find(a => a.id === 'codex-personal');
  assert.equal(codex.enabled, false, 'uninstalled codex-personal must become disabled');
  assert.equal(codex.binary, '/Users/demo/.local/bin/codex', 'codex binary resets to default template path');

  assert.equal(merged.warRoom.commanderAgentId, 'antigravity', 'commander falls back when previous commander is uninstalled');
});

test('binary path migration updates auto-discovered path even when old path previously existed', () => {
  const home = '/Users/demo';
  const vfs = makeVirtualFs({
    '/usr/local/bin/claude': 'file',
    '/opt/homebrew/bin/claude': 'file',
    '/opt/homebrew/bin/dsh': 'file'
  });

  const discovered = discoverAgents('/Users/demo/Workspace', {
    home,
    existsFn: vfs.existsFn,
    isFileFn: vfs.isFileFn,
    readdirFn: vfs.readdirFn,
    whichFn: cmd => {
      if (cmd === 'claude') return '/opt/homebrew/bin/claude';
      if (cmd === 'dsh') return '/opt/homebrew/bin/dsh';
      return '';
    },
    execFileSyncFn: () => '--profile acp'
  });

  const prevAgents = [
    {
      id: 'claude-code',
      name: 'Claude Code',
      binary: '/usr/local/bin/claude',
      approvalLevel: 'turbo',
      enabled: true
    },
    {
      id: 'dsh',
      name: 'DeepSeek',
      binary: '/Users/demo/.local/bin/dsh',
      enabled: true
    }
  ];

  const merged = mergeAgents(discovered.agents, prevAgents, { existsFn: vfs.existsFn });
  assert.equal(merged.find(a => a.id === 'claude-code').binary, '/opt/homebrew/bin/claude');
  assert.equal(merged.find(a => a.id === 'dsh').binary, '/opt/homebrew/bin/dsh');
});

test('explicit userOverrides and disabledByUser are respected while non-overridden fields still refresh', () => {
  const vfs = makeVirtualFs({
    '/opt/custom/bin/claude': 'file'
  });

  const discoveredClaude = {
    id: 'claude-code',
    name: 'Claude Code',
    type: 'claude-code',
    binary: '/opt/homebrew/bin/claude',
    appPath: '/Applications/Claude.app',
    tier: 'T3',
    approvalLevel: 'turbo',
    enabled: true
  };

  // Case 1: explicit disable via userOverrides.enabled = false
  const disabledByOverride = mergeAgentConfig(
    discoveredClaude,
    {
      id: 'claude-code',
      name: 'Paused Claude',
      binary: '/usr/local/bin/claude',
      enabled: false,
      userOverrides: { enabled: false }
    },
    { existsFn: vfs.existsFn }
  );
  assert.equal(disabledByOverride.enabled, false, 'explicit userOverrides.enabled=false must stay disabled');
  assert.equal(disabledByOverride.binary, '/opt/homebrew/bin/claude', 'non-overridden binary still refreshes');
  assert.equal(disabledByOverride.name, 'Paused Claude');

  // Case 2: explicit disable via disabledByUser = true
  const disabledByFlag = mergeAgentConfig(
    discoveredClaude,
    {
      id: 'claude-code',
      disabledByUser: true,
      enabled: false
    },
    { existsFn: vfs.existsFn }
  );
  assert.equal(disabledByFlag.enabled, false, 'disabledByUser=true must keep agent disabled');

  // Case 3: explicit custom binary path via userOverrides object preserves path even if auto-probe differs
  const pinnedBinary = mergeAgentConfig(
    { ...discoveredClaude, enabled: false, binary: undefined },
    {
      id: 'claude-code',
      binary: '/opt/custom/bin/claude',
      userOverrides: { binary: '/opt/custom/bin/claude' },
      enabled: false
    },
    { existsFn: vfs.existsFn }
  );
  assert.equal(pinnedBinary.binary, '/opt/custom/bin/claude', 'explicit userOverrides.binary must win');
  assert.equal(pinnedBinary.enabled, true, 'existing explicit custom binary enables the agent');

  // Case 4: userOverrides as field-name array
  const pinnedArray = mergeAgentConfig(
    discoveredClaude,
    {
      id: 'claude-code',
      binary: '/opt/custom/bin/claude',
      enabled: false,
      userOverrides: ['binary', 'enabled']
    },
    { existsFn: vfs.existsFn }
  );
  assert.equal(pinnedArray.binary, '/opt/custom/bin/claude');
  assert.equal(pinnedArray.enabled, false);

  // Case 5: user-defined custom agents outside built-in list are preserved
  const withCustom = mergeAgents(
    [discoveredClaude],
    [{ id: 'my-custom-agent', name: 'Custom', type: 'desktop', enabled: true }],
    { existsFn: vfs.existsFn }
  );
  assert.equal(withCustom.some(a => a.id === 'my-custom-agent'), true);
});

test('discoverClaudeBinary detects Claude / Claude Desktop embedded binaries when PATH CLI is absent', () => {
  const home = '/Users/demo';
  const bundleBin = path.join(
    home,
    'Library',
    'Application Support',
    'Claude',
    'claude-code',
    '2.1.15',
    'claude.app',
    'Contents',
    'MacOS',
    'claude'
  );
  const vfs = makeVirtualFs({ [bundleBin]: 'file' });

  const found = discoverClaudeBinary({
    home,
    whichFn: () => '',
    isFileFn: vfs.isFileFn,
    readdirFn: vfs.readdirFn
  });
  assert.equal(found, bundleBin);
});

test('CLI end-to-end merge updates config file cleanly on install -> path change -> uninstall', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-discover-test-'));
  try {
    const fakeHome = path.join(tmpDir, 'home');
    const fakeBinA = path.join(fakeHome, '.local', 'bin');
    const fakeBinB = path.join(tmpDir, 'alt-bin');
    const configPath = path.join(tmpDir, 'hub', 'config.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.mkdirSync(fakeBinA, { recursive: true });
    fs.mkdirSync(fakeBinB, { recursive: true });

    // Seed an existing config where claude-code & codex-personal were previously disabled with stale paths
    fs.writeFileSync(configPath, JSON.stringify({
      port: 3299,
      defaultWorkspace: path.join(tmpDir, 'work'),
      agents: [
        {
          id: 'claude-code',
          name: 'Custom Claude CLI',
          approvalLevel: 'ask',
          binary: '/stale/path/claude',
          enabled: false
        },
        {
          id: 'codex-personal',
          name: 'Custom Codex CLI',
          approvalLevel: 'readonly',
          binary: '/stale/path/codex',
          enabled: false
        }
      ]
    }, null, 2), 'utf8');

    const installedClaudeA = path.join(fakeBinA, 'claude');
    const installedClaudeB = path.join(fakeBinB, 'claude');
    const installedCodexA = path.join(fakeBinA, 'codex');
    const installedCodexB = path.join(fakeBinB, 'codex');
    const fakeCodexHome = path.join(fakeHome, '.codex');

    fs.writeFileSync(installedClaudeA, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(installedCodexA, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.mkdirSync(fakeCodexHome, { recursive: true });

    const runCli = pathEnv => execFileSync(
      process.execPath,
      [SCRIPT_PATH, '--no-launchd', '--json', '--config', configPath],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: fakeHome,
          PATH: pathEnv
        }
      }
    );

    // 1. Fresh install: enabled false -> true, stale path -> installed path, user prefs kept
    runCli(`${fakeBinA}:/usr/bin:/bin`);
    const afterInstall = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const claude1 = afterInstall.agents.find(a => a.id === 'claude-code');
    assert.equal(claude1.enabled, true);
    assert.equal(claude1.binary, installedClaudeA);
    assert.equal(claude1.name, 'Custom Claude CLI');
    assert.equal(claude1.approvalLevel, 'ask');

    const codex1 = afterInstall.agents.find(a => a.id === 'codex-personal');
    assert.equal(codex1.enabled, true);
    assert.equal(codex1.binary, installedCodexA);
    assert.equal(codex1.name, 'Custom Codex CLI');
    assert.equal(codex1.approvalLevel, 'readonly');

    // 2. Path migration: moved to fakeBinB -> config updates to new path
    fs.writeFileSync(installedClaudeB, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(installedCodexB, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.unlinkSync(installedClaudeA);
    fs.unlinkSync(installedCodexA);
    runCli(`${fakeBinB}:/usr/bin:/bin`);
    const afterMove = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(afterMove.agents.find(a => a.id === 'claude-code').binary, installedClaudeB);
    assert.equal(afterMove.agents.find(a => a.id === 'codex-personal').binary, installedCodexB);

    // 3. Uninstall: codex-personal & claude-code removed -> flips back to disabled (immune to host PATH)
    fs.unlinkSync(installedClaudeB);
    fs.unlinkSync(installedCodexB);
    fs.rmSync(fakeCodexHome, { recursive: true, force: true });
    runCli('/usr/bin:/bin');
    const afterUninstall = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const codex3 = afterUninstall.agents.find(a => a.id === 'codex-personal');
    assert.equal(codex3.enabled, false);
    assert.equal(codex3.name, 'Custom Codex CLI');
    assert.equal(codex3.approvalLevel, 'readonly');

    const hostSystemClaude = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find(p => fs.existsSync(p));
    const claude3 = afterUninstall.agents.find(a => a.id === 'claude-code');
    if (hostSystemClaude) {
      assert.equal(claude3.binary, hostSystemClaude);
      assert.equal(claude3.enabled, true);
    } else {
      assert.equal(claude3.enabled, false);
      assert.equal('binary' in claude3, false);
    }
    assert.equal(claude3.name, 'Custom Claude CLI');
    assert.equal(claude3.approvalLevel, 'ask');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
