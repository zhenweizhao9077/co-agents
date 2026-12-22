'use strict';

/**
 * Co_Agents Git Worktree Isolation Manager (v2)
 * - Safely isolates concurrent write tasks in dedicated git worktrees & branches
 * - Executes optional repo-level Worktree Setup Hook (.co_agents/setup.sh) + .env symlink carry-over
 * - Produces structured line-numbered Unified Diffs (including untracked files) for inline review annotations
 * - Supports human-in-the-loop one-click conflict-safe merge / discard
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function git(cwd, args, timeoutMs = 15000) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function gitRaw(cwd, args, timeoutMs = 15000) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function getRepoRoot(dir) {
  try {
    return git(dir, ['rev-parse', '--show-toplevel']);
  } catch {
    return null;
  }
}

function getCurrentBranch(repoDir) {
  try {
    const b = git(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return b && b !== 'HEAD' ? b : git(repoDir, ['rev-parse', '--short', 'HEAD']);
  } catch {
    return 'main';
  }
}

function sanitizeSegment(str) {
  return String(str || 'task').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
}

/**
 * Run optional repo Worktree Setup Hook (.co_agents/setup.sh) or symlink root .env files.
 */
function runWorktreeSetupHook(repoRoot, wtPath, { branch, taskId, agentId }) {
  const result = { ran: false, ok: true, linkedEnv: [], output: '' };

  // 1. Auto-symlink missing .env / .env.local from repo root so parallel worktrees can run tests immediately
  for (const envName of ['.env', '.env.local']) {
    const src = path.join(repoRoot, envName);
    const dst = path.join(wtPath, envName);
    try {
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.symlinkSync(src, dst);
        result.linkedEnv.push(envName);
      }
    } catch {}
  }

  // 2. Run explicit .co_agents/setup.sh hook if present in repository root
  const hookScript = path.join(repoRoot, '.co_agents', 'setup.sh');
  if (fs.existsSync(hookScript)) {
    result.ran = true;
    try {
      const out = execFileSync('bash', [hookScript], {
        cwd: wtPath,
        encoding: 'utf8',
        timeout: 60000,
        env: {
          ...process.env,
          CO_AGENTS_REPO_ROOT: repoRoot,
          CO_AGENTS_WORKTREE_PATH: wtPath,
          CO_AGENTS_BRANCH: branch || '',
          CO_AGENTS_TASK_ID: taskId || '',
          CO_AGENTS_AGENT_ID: agentId || ''
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      result.output = String(out || '').trim().slice(0, 800);
    } catch (err) {
      result.ok = false;
      result.output = String(err.stderr || err.stdout || err.message || 'setup hook failed').slice(0, 800);
    }
  }
  return result;
}

/**
 * Create an isolated git worktree for a parallel task step.
 * Falls back gracefully to in_place if target dir is not a git repo or has no commits.
 */
function createWorktree(dir, { threadId, taskId, agentId }) {
  const repoRoot = getRepoRoot(dir);
  if (!repoRoot) {
    return { ok: false, mode: 'in_place', path: dir, reason: '目标目录不是 Git 仓库，自动使用共享目录模式' };
  }

  let headCommit = '';
  try {
    headCommit = git(repoRoot, ['rev-parse', 'HEAD']);
  } catch {
    return { ok: false, mode: 'in_place', path: dir, reason: 'Git 仓库尚无初始提交，自动使用共享目录模式' };
  }

  const baseBranch = getCurrentBranch(repoRoot);
  const shortThread = sanitizeSegment(String(threadId).replace(/^collab-/, ''));
  const safeTask = sanitizeSegment(taskId);
  const safeAgent = sanitizeSegment(agentId);
  const branch = `coagents/${shortThread}/${safeTask}-${safeAgent}`;
  const wtRoot = path.join(repoRoot, '.co_agents', 'worktrees', shortThread);
  const wtPath = path.join(wtRoot, `${safeTask}-${safeAgent}`);

  try {
    fs.mkdirSync(wtRoot, { recursive: true });
    if (fs.existsSync(wtPath)) {
      try { git(repoRoot, ['worktree', 'remove', '--force', wtPath]); } catch {}
    }
    try { git(repoRoot, ['branch', '-D', branch]); } catch {}
    git(repoRoot, ['worktree', 'add', '-b', branch, wtPath, headCommit]);
    const setupHook = runWorktreeSetupHook(repoRoot, wtPath, { branch, taskId, agentId });
    return {
      ok: true,
      mode: 'worktree',
      repoRoot,
      baseBranch,
      branch,
      path: wtPath,
      setupHook
    };
  } catch (err) {
    return {
      ok: false,
      mode: 'in_place',
      path: dir,
      reason: `创建 Worktree 失败，已降级为共享目录：${err.stderr || err.message}`
    };
  }
}

/**
 * Compute uncommitted + committed changes inside a worktree relative to its base branch.
 */
function getWorktreeSummary(worktreePath, baseBranch = 'HEAD') {
  if (!worktreePath || !fs.existsSync(worktreePath)) {
    return { hasChanges: false, changedFiles: [], changedCount: 0, diffStat: '', branch: '' };
  }
  try {
    const branch = getCurrentBranch(worktreePath);
    const statusRaw = gitRaw(worktreePath, ['status', '--porcelain']);
    const uncommittedFiles = statusRaw
      ? statusRaw
          .split('\n')
          .filter(l => l.trim().length > 0)
          .map(l => {
            const body = l.slice(3).trim();
            const arrowIdx = body.indexOf(' -> ');
            return arrowIdx !== -1 ? body.slice(arrowIdx + 4).trim() : body;
          })
      : [];

    let committedFiles = [];
    let diffStat = '';
    try {
      const committedRaw = git(worktreePath, ['diff', '--name-only', `${baseBranch}...HEAD`]);
      committedFiles = committedRaw ? committedRaw.split('\n').filter(Boolean) : [];
      diffStat = git(worktreePath, ['diff', '--stat', `${baseBranch}`]);
    } catch {
      try { diffStat = git(worktreePath, ['diff', '--stat']); } catch {}
    }

    const changedFiles = Array.from(new Set([...committedFiles, ...uncommittedFiles]))
      .filter(f => !f.startsWith('.co_agents/'));

    return {
      hasChanges: changedFiles.length > 0,
      changedFiles: changedFiles.slice(0, 40),
      changedCount: changedFiles.length,
      diffStat: diffStat.slice(0, 1200),
      branch
    };
  } catch (err) {
    return { hasChanges: false, changedFiles: [], changedCount: 0, diffStat: '', error: err.message };
  }
}

/**
 * Parse unified diff text into structured per-file hunks with exact old/new line numbers
 * so UI can render clickable line-anchored review annotations.
 */
function parseUnifiedDiff(diffText) {
  const files = [];
  const lines = String(diffText || '').split('\n');
  let curFile = null;
  let curHunk = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const filePath = m ? m[2] : line.slice('diff --git '.length);
      if (filePath.startsWith('.co_agents/')) {
        curFile = null;
        curHunk = null;
        continue;
      }
      curFile = { path: filePath, status: 'modified', additions: 0, deletions: 0, hunks: [] };
      files.push(curFile);
      curHunk = null;
      continue;
    }
    if (!curFile) continue;
    if (line.startsWith('new file mode')) {
      curFile.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      curFile.status = 'deleted';
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ')) {
      continue;
    }
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      curHunk = { header: line, lines: [] };
      curFile.hunks.push(curHunk);
      continue;
    }
    if (!curHunk) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      curFile.additions++;
      curHunk.lines.push({ type: 'add', oldLine: null, newLine: newLine++, content: line.slice(1) });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      curFile.deletions++;
      curHunk.lines.push({ type: 'del', oldLine: oldLine++, newLine: null, content: line.slice(1) });
    } else if (line.startsWith(' ')) {
      curHunk.lines.push({ type: 'context', oldLine: oldLine++, newLine: newLine++, content: line.slice(1) });
    }
  }
  return files;
}

/**
 * Produce structured line-numbered diff for a worktree (tracked + untracked files) relative to baseBranch.
 */
function getWorktreeDiff(worktreePath, baseBranch = 'HEAD', { maxFiles = 35, maxChars = 280000 } = {}) {
  if (!worktreePath || !fs.existsSync(worktreePath)) {
    return { ok: false, error: 'Worktree 目录不存在或已被清理', files: [] };
  }
  try {
    let rawDiff = '';
    try {
      rawDiff = gitRaw(worktreePath, ['diff', '--no-color', '-U3', baseBranch, '--', '.', ':!.co_agents']);
    } catch {
      rawDiff = gitRaw(worktreePath, ['diff', '--no-color', '-U3', '--', '.', ':!.co_agents']);
    }
    const truncated = rawDiff.length > maxChars;
    const files = parseUnifiedDiff(rawDiff.slice(0, maxChars)).slice(0, maxFiles);

    // Include untracked new files as synthetic "added" hunks so newly created files can also be annotated
    const existingPaths = new Set(files.map(f => f.path));
    const untrackedRaw = git(worktreePath, ['ls-files', '--others', '--exclude-standard']);
    const untracked = untrackedRaw
      ? untrackedRaw.split('\n').filter(f => f && !f.startsWith('.co_agents/') && !existingPaths.has(f))
      : [];

    for (const rel of untracked) {
      if (files.length >= maxFiles) break;
      const full = path.join(worktreePath, rel);
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > 64 * 1024) continue;
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) continue; // skip binary files
        const contentLines = buf.toString('utf8').split('\n');
        files.push({
          path: rel,
          status: 'added',
          additions: contentLines.length,
          deletions: 0,
          hunks: [{
            header: `@@ -0,0 +1,${contentLines.length} @@ (新文件)`,
            lines: contentLines.slice(0, 300).map((c, idx) => ({
              type: 'add',
              oldLine: null,
              newLine: idx + 1,
              content: c
            }))
          }]
        });
      } catch {}
    }

    return {
      ok: true,
      branch: getCurrentBranch(worktreePath),
      baseBranch,
      truncated,
      fileCount: files.length,
      files
    };
  } catch (err) {
    return { ok: false, error: err.stderr || err.message, files: [] };
  }
}

/**
 * Dry-run conflict check using `git merge-tree` in memory without touching the main working tree.
 */
function checkMergeConflicts(repoRoot, branch, targetRef = 'HEAD') {
  if (!repoRoot || !branch) {
    return { ok: false, hasConflicts: false, conflictFiles: [], error: '缺少仓库或分支信息' };
  }
  try {
    const mergeBase = git(repoRoot, ['merge-base', targetRef, branch]);
    const treeOut = gitRaw(repoRoot, ['merge-tree', mergeBase, targetRef, branch], 15000);
    const hasConflicts = /^(?:\+<<<<<<< |<<<<<<< )/m.test(treeOut) || /^changed in both$/m.test(treeOut);
    const conflictFiles = [];
    if (hasConflicts) {
      const lines = treeOut.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim() === 'changed in both') {
          for (let j = i + 1; j <= Math.min(i + 4, lines.length - 1); j++) {
            const m = lines[j].match(/\s+(?:base|our|their)\s+\d+\s+[0-9a-f]+\s+(.+)$/);
            if (m && m[1] && !conflictFiles.includes(m[1].trim())) {
              conflictFiles.push(m[1].trim());
            }
          }
        }
      }
    }
    return {
      ok: true,
      hasConflicts,
      conflictFiles
    };
  } catch (err) {
    return {
      ok: false,
      hasConflicts: false,
      conflictFiles: [],
      error: err.stderr || err.message
    };
  }
}

/**
 * Pre-merge Verification Gate:
 * 1. Runs `.co_agents/verify.sh` or explicit `verifyCommand` if configured;
 * 2. Always validates syntax of modified `.json` and `.js`/`.cjs` files in the worktree (<150ms)
 *    so broken syntax or corrupt JSON can never be merged into the main branch silently.
 */
function verifyWorktreeBeforeMerge(worktreePath, {
  baseBranch = 'HEAD',
  verifyCommand = '',
  timeoutMs = 60000
} = {}) {
  if (!worktreePath || !fs.existsSync(worktreePath)) {
    return { ok: true, skipped: true, reason: 'no_worktree_dir', checkedFiles: 0 };
  }

  const summary = getWorktreeSummary(worktreePath, baseBranch);
  const changedFiles = summary.changedFiles || [];
  const syntaxFailures = [];
  let checkedFiles = 0;

  for (const rel of changedFiles) {
    if (!rel || rel.includes('node_modules/')) continue;
    const full = path.join(worktreePath, rel);
    if (!fs.existsSync(full)) continue;
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }

    if (rel.endsWith('.json')) {
      checkedFiles++;
      try {
        JSON.parse(fs.readFileSync(full, 'utf8'));
      } catch (err) {
        syntaxFailures.push(`${rel}: JSON 格式错误 (${err.message})`);
      }
    } else if (rel.endsWith('.js') || rel.endsWith('.cjs') || rel.endsWith('.mjs')) {
      checkedFiles++;
      try {
        execFileSync(process.execPath, ['--check', full], {
          cwd: worktreePath,
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'pipe']
        });
      } catch (err) {
        const msg = String(err.stderr || err.message || 'syntax error').trim().split('\n').slice(0, 3).join(' ');
        syntaxFailures.push(`${rel}: JS 语法校验失败 (${msg.slice(0, 220)})`);
      }
    }
  }

  if (syntaxFailures.length > 0) {
    return {
      ok: false,
      stage: 'static_syntax',
      checkedFiles,
      failedFiles: syntaxFailures,
      error: `合并前语法门禁拦截（共 ${syntaxFailures.length} 处错误）：\n${syntaxFailures.join('\n')}`
    };
  }

  const customHook = path.join(worktreePath, '.co_agents', 'verify.sh');
  const cmdToRun = String(verifyCommand || '').trim();
  if (cmdToRun || fs.existsSync(customHook)) {
    try {
      const out = cmdToRun
        ? execFileSync('bash', ['-lc', cmdToRun], {
            cwd: worktreePath,
            encoding: 'utf8',
            timeout: timeoutMs,
            stdio: ['ignore', 'pipe', 'pipe']
          })
        : execFileSync('bash', [customHook], {
            cwd: worktreePath,
            encoding: 'utf8',
            timeout: timeoutMs,
            stdio: ['ignore', 'pipe', 'pipe']
          });
      return {
        ok: true,
        stage: cmdToRun ? 'custom_command' : 'verify_hook',
        checkedFiles,
        output: String(out || '').trim().slice(-600)
      };
    } catch (err) {
      const detail = String(err.stderr || err.stdout || err.message || 'verify failed').trim().slice(-800);
      return {
        ok: false,
        stage: cmdToRun ? 'custom_command' : 'verify_hook',
        checkedFiles,
        error: `合并前验证脚本未通过，已拦截合并：\n${detail}`
      };
    }
  }

  return {
    ok: true,
    stage: 'static_syntax',
    checkedFiles
  };
}

/**
 * Commit any pending changes in the worktree, run verification gate, and merge its branch into main repo.
 * Aborts cleanly on verification failure or git conflict so main working tree is never left dirty.
 */
function mergeWorktree(repoRoot, worktreePath, branch, commitMsg, options = {}) {
  if (!repoRoot || !branch) {
    return { ok: false, error: '缺少仓库或分支信息' };
  }
  try {
    let verification = null;
    if (!options.skipVerify && worktreePath && fs.existsSync(worktreePath)) {
      verification = verifyWorktreeBeforeMerge(worktreePath, {
        baseBranch: options.baseBranch || 'HEAD',
        verifyCommand: options.verifyCommand || ''
      });
      if (!verification.ok) {
        return {
          ok: false,
          merged: false,
          verificationFailed: true,
          verification,
          error: verification.error
        };
      }
    }

    if (worktreePath && fs.existsSync(worktreePath)) {
      const statusRaw = git(worktreePath, ['status', '--porcelain']);
      if (statusRaw) {
        git(worktreePath, ['add', '-A']);
        try { git(worktreePath, ['reset', '--', '.co_agents']); } catch {}
        const staged = git(worktreePath, ['diff', '--cached', '--name-only']);
        if (staged) {
          git(worktreePath, ['commit', '-m', commitMsg || `Co_Agents: merge ${branch}`]);
        }
      }
    }

    const ahead = git(repoRoot, ['rev-list', '--count', `HEAD..${branch}`]);
    if (Number(ahead) === 0) {
      return { ok: true, merged: false, verification, message: '该 Worktree 无代码变更需要合并。' };
    }

    try {
      const out = git(repoRoot, ['merge', '--no-ff', '-m', commitMsg || `Merge ${branch} (Co_Agents)`, branch]);
      return { ok: true, merged: true, verification, message: out || `已成功合并分支 ${branch}` };
    } catch (mergeErr) {
      let conflicts = '';
      try { conflicts = git(repoRoot, ['diff', '--name-only', '--diff-filter=U']); } catch {}
      try { git(repoRoot, ['merge', '--abort']); } catch {}
      return {
        ok: false,
        merged: false,
        verification,
        error: `合并冲突，已自动回滚保持主目录干净。冲突文件：\n${conflicts || mergeErr.stderr || mergeErr.message}`
      };
    }
  } catch (err) {
    return { ok: false, merged: false, error: err.stderr || err.message };
  }
}

/**
 * Remove a worktree directory and delete its temporary branch.
 */
function discardWorktree(repoRoot, worktreePath, branch) {
  try {
    if (repoRoot && worktreePath && fs.existsSync(worktreePath)) {
      git(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
    }
    if (repoRoot && branch) {
      try { git(repoRoot, ['branch', '-D', branch]); } catch {}
    }
    return { ok: true, message: `已清理 Worktree 及分支 ${branch || ''}` };
  } catch (err) {
    return { ok: false, error: err.stderr || err.message };
  }
}

module.exports = {
  getRepoRoot,
  getCurrentBranch,
  createWorktree,
  runWorktreeSetupHook,
  getWorktreeSummary,
  getWorktreeDiff,
  parseUnifiedDiff,
  checkMergeConflicts,
  verifyWorktreeBeforeMerge,
  mergeWorktree,
  discardWorktree
};
