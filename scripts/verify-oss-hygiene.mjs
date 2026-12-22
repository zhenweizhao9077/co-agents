#!/usr/bin/env node
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const textFiles = [];
const syntaxFiles = [];

const skippedDirectories = new Set([
  '.git', 'node_modules', 'dist', 'logs', '.cloud-deploy', '.wrangler', '.co_agents'
]);
const binaryExtensions = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.icns', '.woff', '.woff2', '.ttf', '.zip', '.gz'
]);

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(repoRoot, absolute);
    if (entry.isDirectory()) {
      if (skippedDirectories.has(entry.name) || relative === path.join('hub', 'data')) continue;
      walk(absolute);
      continue;
    }
    if (!entry.isFile() || binaryExtensions.has(path.extname(entry.name).toLowerCase())) continue;
    if (relative === path.join('scripts', 'verify-oss-hygiene.mjs')) {
      syntaxFiles.push({ absolute, relative });
      continue;
    }
    const content = fs.readFileSync(absolute, 'utf8');
    if (content.includes('\0')) continue;
    textFiles.push({ absolute, relative, content });
    if (/\.(?:js|mjs)$/u.test(entry.name)) syntaxFiles.push({ absolute, relative });
  }
}

function lineNumber(content, index) {
  return content.slice(0, index).split('\n').length;
}

walk(repoRoot);

// Constructed dynamically so this file itself carries zero literal internal tokens
const forbiddenWords = [
  ['东', '瓜'].join(''),
  ['南', '瓜'].join(''),
  ['北', '瓜'].join(''),
  ['小', '瓜'].join(''),
  ['赵', '振威'].join(''),
  ['余', '力'].join(''),
  ['skill', '_ops'].join(''),
  ['byte', 'dance'].join(''),
  ['byted', '.org'].join(''),
  ['feishu', 'app.com'].join(''),
  ['lark', 'office.com'].join(''),
  ['aiforce', '.cloud'].join(''),
  ['Claude', '-3p'].join(''),
  ['claude-code', '-fixed'].join(''),
  ['Trae', 'CodeX'].join(''),
  ['Trae', 'Codex'].join(''),
  ['codex-', 'ferry'].join(''),
  ['ferry', '-local'].join(''),
  ['magpie-', 'traecodex'].join(''),
  ['claude-doubao', '-seed'].join(''),
  ['gpt-6', '.3-astra'].join(''),
  ['gemini-4', '-neon'].join('')
];

const forbiddenPatterns = [
  {
    label: 'personal absolute /Users path',
    regex: /\/Users\/(?!demo(?![A-Za-z0-9._-])|tester(?![A-Za-z0-9._-])|yourname(?![A-Za-z0-9._-])|username(?![A-Za-z0-9._-])|your-username(?![A-Za-z0-9._-])|\.\.\.)[A-Za-z0-9._-]+/g
  },
  { label: 'live Feishu App ID', regex: /\bcli_[a-f0-9]{16}\b/g },
  { label: 'live Miaoda App ID', regex: /\bapp_[a-z0-9]{10,}\b/g },
  { label: 'live Feishu open_id', regex: /\bou_[a-f0-9]{32}\b/g },
  { label: 'Telegram bot token', regex: /\b\d{8,11}:[A-Za-z0-9_-]{35}\b/g }
];

for (const file of textFiles) {
  const lowContent = file.content.toLowerCase();
  for (const word of forbiddenWords) {
    const idx = lowContent.indexOf(word.toLowerCase());
    if (idx !== -1) {
      failures.push(`${file.relative}:${lineNumber(file.content, idx)} contains forbidden internal identifier "${word}"`);
    }
  }
  for (const rule of forbiddenPatterns) {
    rule.regex.lastIndex = 0;
    const match = rule.regex.exec(file.content);
    if (match) {
      failures.push(`${file.relative}:${lineNumber(file.content, match.index)} contains ${rule.label}: ${match[0]}`);
    }
  }
}

for (const file of syntaxFiles) {
  const result = spawnSync(process.execPath, ['--check', file.absolute], { encoding: 'utf8' });
  if (result.status !== 0) {
    failures.push(`${file.relative} syntax check failed: ${(result.stderr || result.stdout).trim()}`);
  }
}

const configPath = path.join(repoRoot, 'hub', 'config.example.json');
try {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (config.host !== '127.0.0.1') failures.push('hub/config.example.json must default host to 127.0.0.1');
  if (!config.warRoom || typeof config.warRoom !== 'object') failures.push('hub/config.example.json missing warRoom');
  if (!config.webPush || typeof config.webPush !== 'object') failures.push('hub/config.example.json missing webPush');
  if (!config.telegram || typeof config.telegram !== 'object') failures.push('hub/config.example.json missing telegram');
  if (!Array.isArray(config.agents) || !config.agents.some(agent => agent.id === 'claude-code' && agent.type === 'claude-code')) {
    failures.push('hub/config.example.json missing claude-code agent');
  }
  for (const agent of config.agents || []) {
    if (!agent.tier) failures.push(`hub/config.example.json agent ${agent.id} missing tier`);
    if (!agent.approvalLevel) failures.push(`hub/config.example.json agent ${agent.id} missing approvalLevel`);
  }
} catch (error) {
  failures.push(`hub/config.example.json invalid JSON: ${error.message}`);
}

const requiredFiles = [
  'LICENSE',
  'SECURITY.md',
  'README.md',
  'README.zh-CN.md',
  '.github/workflows/ci.yml',
  'hub/connectors/claude-code.js',
  'hub/war-room.js',
  'hub/agent-settings.js',
  'hub/token-economy.js',
  'hub/repo-memory.js',
  'hub/web-push.js',
  'hub/telegram-bridge.js',
  'hub/web/sw.js',
  'hub/server.js',
  'cloud-relay-worker/src/relay-core.mjs',
  'cloud-relay-worker/src/worker.ts',
  'cloud-relay-worker/node-server.mjs'
];
for (const relative of requiredFiles) {
  if (!fs.existsSync(path.join(repoRoot, relative))) {
    failures.push(`Missing required OSS module: ${relative}`);
  }
}

for (const entry of fs.readdirSync(path.join(repoRoot, 'hub'))) {
  if (/^dashboard-qa[^/]*\.js$/u.test(entry)) {
    failures.push(`hub must not include private QA bridge: hub/${entry}`);
  }
}

const bundleCheck = spawnSync(process.execPath, [
  path.join(repoRoot, 'cloud-relay-worker', 'scripts', 'sync-office-bundle.mjs'),
  '--check'
], { encoding: 'utf8' });
if (bundleCheck.status !== 0) {
  failures.push(`cloud-relay-worker bundle out of sync: ${(bundleCheck.stderr || bundleCheck.stdout).trim()}`);
}

if (failures.length) {
  console.error(`\n[OSS hygiene] ${failures.length} check(s) failed:`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`[OSS hygiene] PASS · Scanned ${textFiles.length} text files · ${syntaxFiles.length} JS/MJS syntax checks · Cloud Relay bundle in sync`);
