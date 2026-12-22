'use strict';

/**
 * Bidirectional Antigravity ACP Connector (powered by unified acp-core + antigravity dialect)
 *
 * Isolates Feishu/Hub ACP `settings.json` (`~/.gemini/antigravity-acp`) from Antigravity Desktop
 * (`~/.gemini/antigravity`) while symlinking shared session/auth stores (`brain`, `conversations`, etc.).
 * Desktop stays smooth (`always-proceed` + PreToolUse red-line hook) while ACP enforces strict
 * 3-layer Hub policy gating (`CO_AGENTS_ACP_MANAGED=1`).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { AcpClient } = require('./acp-core');
const { findAgyBinary, normalizeApprovalLevel, dialect } = require('./dialects/antigravity');

const ACP_APP_DATA_NAME = 'antigravity-acp';

const ACP_SLUG_TO_DISPLAY_MODEL = {
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash-thinking': 'Gemini 2.5 Flash Thinking',
  'gemini-2.5-flash': 'Gemini 2.5 Flash'
};

function resolveSettingsDisplayModel(preferredModel = '') {
  const raw = String(preferredModel || '').trim();
  if (!raw) return 'Gemini 2.5 Pro';
  return ACP_SLUG_TO_DISPLAY_MODEL[raw.toLowerCase()] || raw;
}

function ensureAcpAppDataDir(preferredModel = '') {
  const home = os.homedir();
  const geminiRoot = path.join(home, '.gemini');
  const srcDir = path.join(geminiRoot, 'antigravity');
  const acpDir = path.join(geminiRoot, ACP_APP_DATA_NAME);

  try {
    fs.mkdirSync(acpDir, { recursive: true });
    if (fs.existsSync(srcDir)) {
      for (const entry of fs.readdirSync(srcDir)) {
        if (entry === 'settings.json') continue;
        const target = path.join(srcDir, entry);
        const linkPath = path.join(acpDir, entry);
        try {
          const lst = fs.lstatSync(linkPath);
          if (lst.isSymbolicLink() && fs.readlinkSync(linkPath) === target) continue;
          if (lst.isSymbolicLink()) fs.unlinkSync(linkPath);
          else continue;
        } catch {
          // linkPath does not exist yet
        }
        try {
          fs.symlinkSync(target, linkPath);
        } catch {}
      }
    }

    const modelName = resolveSettingsDisplayModel(preferredModel);
    const strictSettings = {
      $schema: 'https://antigravity.google/schemas/v1/settings.json',
      model: modelName,
      agentMode: '',
      toolPermission: 'strict',
      allowNonWorkspaceAccess: false,
      artifactReviewPolicy: 'always-proceed',
      enableTerminalSandbox: false,
      permissions: {
        deny: [
          'command(rm -rf)',
          'command(sudo)',
          'command(agy conversations clean)',
          'command(mkfs)',
          'command(dd)',
          'command(shutdown)',
          'command(reboot)',
          `read_file(${path.join(home, '.ssh')})`,
          `write_file(${path.join(home, '.ssh')})`,
          `read_file(${path.join(home, '.aws')})`,
          `write_file(${path.join(home, '.aws')})`
        ]
      }
    };
    fs.writeFileSync(
      path.join(acpDir, 'settings.json'),
      JSON.stringify(strictSettings, null, 2) + '\n',
      'utf8'
    );
    return ACP_APP_DATA_NAME;
  } catch {
    return 'antigravity';
  }
}

const client = new AcpClient({
  agentType: 'antigravity',
  displayName: 'Antigravity',
  dialect,
  resolveLaunch: agentConfig => {
    const bin = findAgyBinary();
    if (!bin) return null;
    const appDataName = ensureAcpAppDataDir(agentConfig?.defaultModel);
    const args = ['acp', '--stdio', '--app-data-dir', appDataName];
    // Only explicit opt-in turbo-unsafe skips permissions at transport layer;
    // default Guardrailed Turbo ("turbo") routes all tool requests through Hub's policy engine.
    if (normalizeApprovalLevel(agentConfig?.approvalLevel) === 'turbo-unsafe') {
      args.push('--dangerously-skip-permissions');
    }
    return {
      command: bin,
      args,
      env: {
        CO_AGENTS_ACP_MANAGED: '1'
      }
    };
  }
});

client.ensureAcpAppDataDir = ensureAcpAppDataDir;
client.ACP_APP_DATA_NAME = ACP_APP_DATA_NAME;

module.exports = client;
