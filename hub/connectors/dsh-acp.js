'use strict';

/**
 * Bidirectional DeepSeek Harness (DSH) ACP Connector
 * Uses official `dsh --profile acp` over JSON-RPC 2.0 stdio for:
 *  - Native session/new, session/resume, session/prompt, session/cancel
 *  - Real-time streaming thoughts, tool calls, and text deltas
 *  - True interactive remote approval via session/request_permission
 *  - Lazy-started read-only ACP instance (`DSH_PERMISSION_MODE=read-only`) dedicated to `external_group`
 */

const { AcpClient } = require('./acp-core');
const { findDshBinary, buildDshProviderPatchArgs, dialect } = require('./dialects/dsh');

function buildDshLaunch(extraEnv = null) {
  const bin = findDshBinary();
  if (!bin) return null;
  const patchArgs = buildDshProviderPatchArgs('acp');
  return {
    command: bin,
    args: ['--profile', 'acp', ...patchArgs],
    ...(extraEnv ? { env: extraEnv } : {})
  };
}

const client = new AcpClient({
  agentType: 'dsh',
  displayName: 'DeepSeek Harness',
  dialect,
  resolveLaunch: () => buildDshLaunch()
});

const readOnlyClient = new AcpClient({
  agentType: 'dsh',
  displayName: 'DeepSeek Harness (Read-Only)',
  dialect,
  resolveLaunch: () => buildDshLaunch({ DSH_PERMISSION_MODE: 'read-only' })
});

client.readOnlyClient = readOnlyClient;
client.getClientForAudience = function getClientForAudience(audience) {
  return audience === 'external_group' ? readOnlyClient : client;
};

module.exports = client;
