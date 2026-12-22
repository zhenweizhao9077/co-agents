'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function getDesktopAgentStatus(agent) {
  const st = safeStat(agent.dataDir);
  if (!st) return 'idle';
  // Check recent modification in dataDir top level
  try {
    const files = fs.readdirSync(agent.dataDir);
    const now = Date.now();
    for (const f of files) {
      const fst = safeStat(path.join(agent.dataDir, f));
      if (fst && now - fst.mtimeMs < 90 * 1000) return 'running';
    }
  } catch {}
  return 'idle';
}

function dispatchToDesktopAgent(agent, { prompt, cwd }) {
  // Write task handoff file into target workspace .co_agents/inbox/ so MCP or user can pick up directly,
  // and bring the desktop app forward if needed.
  const workdir = (cwd && cwd !== '~') ? cwd.replace(/^~/, process.env.HOME || '') : process.env.HOME;
  const inboxDir = path.join(workdir, '.co_agents', 'inbox');
  try {
    fs.mkdirSync(inboxDir, { recursive: true });
    const file = path.join(inboxDir, `${agent.id}-${Date.now()}.md`);
    fs.writeFileSync(
      file,
      `# Task for ${agent.name}\n\n- Workspace: ${workdir}\n- DispatchedAt: ${new Date().toISOString()}\n\n## Instruction\n\n${prompt}\n`,
      'utf8'
    );
    // Copy prompt to macOS clipboard for instant paste if user opens the desktop app (skip during node --test & non-macOS)
    if (process.platform === 'darwin' && !process.env.NODE_TEST_CONTEXT) {
      try {
        const pb = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        pb.on('error', () => {});
        pb.stdin?.on('error', () => {});
        pb.stdin?.end(String(prompt || ''));
      } catch {}
    }
    return {
      ok: true,
      note: `任务已投递至 ${path.join(workdir, '.co_agents/inbox/')}（供 ${agent.name} 通过 MCP 读取，同时已复制指令到剪贴板）。`
    };
  } catch (err) {
    return { ok: false, note: `投递失败: ${err.message}` };
  }
}

module.exports = {
  getDesktopAgentStatus,
  dispatchToDesktopAgent
};
