'use strict';

/**
 * Co_Agents Context Continuity, Artifact Offloading & Structured Compaction Engine
 * -------------------------------------------------------------------------
 * Benchmarks against Anthropic Context Engineering, LangChain Deep Agents Tool Offloading,
 * and OpenAI Structured Compaction — with 0 extra orchestration LLM tokens:
 *
 * 1. Tiered Artifact Offloading (`offloadLargeOutput`):
 *    Automatically spills bulky step outputs, logs, or diffs (> threshold) to
 *    `.co_agents/artifacts/<id>.md`, returning a compact structured pointer with
 *    extracted key lines & failure signals so downstream contexts never bloat or lose detail.
 *
 * 2. Signal-Preserving Escalation & Handoff Compaction (`buildStructuredHandoffPackage`):
 *    Replaces naive message slicing with a 5-part structured brief:
 *      - North-Star Goal (pinned first user intent to prevent context rot)
 *      - Live Git Snapshot (`status --short` + `diff --stat` + offloaded patch pointer if large)
 *      - Extracted Failure & Stack Signals (errors, non-zero exits, assertions hoisted to top)
 *      - Attempted Actions & Dead-Ends (deduplicated tool/file trace to prevent repeat loops)
 *      - Compacted Turn Digest (older turns compressed to 1-line trajectory + verbatim recent turns)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DEFAULT_OFFLOAD_THRESHOLD_CHARS = 2400;
const DEFAULT_INLINE_PREVIEW_CHARS = 900;
const ERROR_SIGNAL_RE = /(?:error|exception|assert(?:ion)?error|typeerror|referenceerror|syntaxerror|fail(?:ed|ure)?|panic|fatal|enoent|eacces|eperm|timed?\s*out|exit\s+code\s+[1-9]\d*|rate[\s_-]*limit|429|冲突|报错|失败|异常)/i;

function sanitizeId(raw, fallback = 'artifact') {
  const clean = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean.slice(0, 48) || fallback;
}

function ensureArtifactsDir(workspaceDir) {
  const artDir = path.join(workspaceDir, '.co_agents', 'artifacts');
  fs.mkdirSync(artDir, { recursive: true });
  return artDir;
}

/**
 * Deterministically extract high-signal error / failure lines from raw text or logs.
 */
function extractFailureSignals(texts = [], { maxLines = 8, maxLineLength = 180 } = {}) {
  const inputs = Array.isArray(texts) ? texts : [texts];
  const seen = new Set();
  const signals = [];

  for (const block of inputs) {
    if (!block) continue;
    const lines = String(block).split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.length < 4) continue;
      if (!ERROR_SIGNAL_RE.test(line)) continue;
      // Skip generic harmless phrases like "0 errors" or "fail 0"
      if (/\b(?:0\s+errors?|0\s+failures?|fail\s+0|errors?:\s*0)\b/i.test(line)) continue;
      const clipped = line.slice(0, maxLineLength);
      const normKey = clipped.toLowerCase().replace(/\s+/g, ' ');
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      signals.push(clipped);
      if (signals.length >= maxLines) return signals;
    }
  }
  return signals;
}

/**
 * Summarize tool usage & attempted paths across messages so the receiving agent
 * doesn't repeat failed commands or re-explore already inspected dead-ends.
 */
function extractAttemptedActions(messages = [], { maxItems = 10 } = {}) {
  const actions = [];
  const seen = new Set();

  for (const m of messages || []) {
    if (!m || !Array.isArray(m.tools)) continue;
    for (const t of m.tools) {
      if (!t) continue;
      const name = String(t.name || 'Tool').trim();
      const sum = String(t.summary || '').trim().replace(/\s+/g, ' ').slice(0, 110);
      const entry = sum ? `${name}: ${sum}` : name;
      if (seen.has(entry)) continue;
      seen.add(entry);
      actions.push(entry);
    }
  }
  // Keep most recent actions if exceeding maxItems
  return actions.slice(-maxItems);
}

/**
 * Offload bulky output/log/diff content to `.co_agents/artifacts/` when it exceeds thresholdChars,
 * returning an inline summary + file pointer instead of truncating away crucial evidence.
 */
function offloadLargeOutput({
  workspaceDir,
  label = 'step-output',
  content = '',
  ext = '.md',
  thresholdChars = DEFAULT_OFFLOAD_THRESHOLD_CHARS,
  inlinePreviewChars = DEFAULT_INLINE_PREVIEW_CHARS
} = {}) {
  const text = String(content || '');
  if (!workspaceDir || text.length <= thresholdChars) {
    return {
      offloaded: false,
      inlineText: text,
      artifactPath: null,
      relativePath: null,
      originalChars: text.length,
      savedChars: 0,
      failureSignals: []
    };
  }

  try {
    const artDir = ensureArtifactsDir(workspaceDir);
    const hash = crypto.createHash('sha1').update(text).digest('hex').slice(0, 8);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeLabel = sanitizeId(label, 'output');
    const safeExt = ext.startsWith('.') ? ext : `.${ext}`;
    const fileName = `${safeLabel}-${stamp}-${hash}${safeExt}`;
    const fullPath = path.join(artDir, fileName);
    const relPath = path.join('.co_agents', 'artifacts', fileName);

    fs.writeFileSync(fullPath, text, 'utf8');

    const headLen = Math.floor(inlinePreviewChars * 0.65);
    const tailLen = Math.max(180, inlinePreviewChars - headLen);
    const head = text.slice(0, headLen).trim();
    const tail = text.slice(-tailLen).trim();
    const failureSignals = extractFailureSignals([text], { maxLines: 5 });

    const pointerLines = [
      head,
      `\n... [已自动卸载 ${text.length} 字符完整载荷至 ${relPath}，共省去 ${Math.max(0, text.length - inlinePreviewChars)} 字符上下文占用] ...`,
      failureSignals.length ? `关键异常信号摘录：\n${failureSignals.map(s => `  - ${s}`).join('\n')}` : '',
      `尾部输出预览：\n${tail}`,
      `> 如需核对完整细节，请按需读取文件 \`${relPath}\`。`
    ].filter(Boolean);

    const inlineText = pointerLines.join('\n');
    return {
      offloaded: true,
      inlineText,
      artifactPath: fullPath,
      relativePath: relPath,
      originalChars: text.length,
      savedChars: Math.max(0, text.length - inlineText.length),
      failureSignals
    };
  } catch {
    // Graceful fallback if workspace is read-only
    return {
      offloaded: false,
      inlineText: text.slice(0, thresholdChars) + `\n...(输出超长已截断，总长 ${text.length} 字符)`,
      artifactPath: null,
      relativePath: null,
      originalChars: text.length,
      savedChars: Math.max(0, text.length - thresholdChars),
      failureSignals: extractFailureSignals([text], { maxLines: 4 })
    };
  }
}

/**
 * Inspect live Git repository status, diff stat, and optional offloaded patch for handoff.
 */
function captureGitWorkspaceSnapshot(dir, { offloadPatchOverChars = 2200 } = {}) {
  if (!dir || !fs.existsSync(dir)) return null;
  try {
    const inside = execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], {
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
    if (inside !== 'true') return null;
  } catch {
    return null;
  }

  let branch = '';
  let statusShort = '';
  let diffStat = '';
  let rawDiff = '';

  try {
    branch = execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
  } catch {}

  try {
    statusShort = execFileSync('git', ['-C', dir, 'status', '--short', '--', '.', ':!.co_agents'], {
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
  } catch {}

  try {
    diffStat = execFileSync('git', ['-C', dir, 'diff', '--stat', 'HEAD', '--', '.', ':!.co_agents'], {
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
  } catch {}

  try {
    rawDiff = execFileSync('git', ['-C', dir, 'diff', '--no-color', '-U2', 'HEAD', '--', '.', ':!.co_agents'], {
      timeout: 2500,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    }).toString('utf8').trim();
  } catch {}

  if (!statusShort && !diffStat && !rawDiff) {
    return {
      branch,
      clean: true,
      summaryText: `Git 分支 \`${branch || 'HEAD'}\`：当前工作区干净（无未提交改动）。`
    };
  }

  let patchSection = '';
  let patchArtifact = null;
  if (rawDiff) {
    if (rawDiff.length > offloadPatchOverChars) {
      const off = offloadLargeOutput({
        workspaceDir: dir,
        label: 'handoff-git-diff',
        content: rawDiff,
        ext: '.patch',
        thresholdChars: offloadPatchOverChars,
        inlinePreviewChars: 800
      });
      patchArtifact = off.relativePath;
      patchSection = off.relativePath
        ? `完整未提交 Diff (${rawDiff.length} chars) 已卸载至 \`${off.relativePath}\`，核心预览：\n\`\`\`diff\n${rawDiff.slice(0, 680)}\n\`\`\``
        : `Diff 预览：\n\`\`\`diff\n${rawDiff.slice(0, 680)}\n\`\`\``;
    } else {
      patchSection = `未提交代码 Diff：\n\`\`\`diff\n${rawDiff}\n\`\`\``;
    }
  }

  const lines = [
    `Git 分支：\`${branch || 'HEAD'}\``,
    statusShort ? `未提交状态 (git status --short)：\n${statusShort.slice(0, 800)}` : '',
    diffStat ? `变更统计 (git diff --stat)：\n${diffStat.slice(0, 700)}` : '',
    patchSection
  ].filter(Boolean);

  return {
    branch,
    clean: false,
    statusShort,
    diffStat,
    patchArtifact,
    summaryText: lines.join('\n\n')
  };
}

/**
 * Compact conversation messages into:
 * - Pinned North-Star user goal (first user message)
 * - 1-line trajectory digest for older turns (turns before the last `recentVerbatimCount`)
 * - Structured verbatim summary of the latest turns
 */
function compactConversationHistory(messages = [], { recentVerbatimCount = 4, sourceAgentName = '前序模型' } = {}) {
  const list = (messages || []).filter(m => m && String(m.text || '').trim());
  if (!list.length) {
    return {
      northStarGoal: '',
      olderDigest: '',
      recentVerbatim: '（无历史文本记录，请直接检查工作区代码现状）',
      compactedTurns: 0
    };
  }

  const firstUser = list.find(m => m.from === 'me');
  const northStarGoal = firstUser ? String(firstUser.text || '').trim().slice(0, 600) : '';

  const cutoff = Math.max(0, list.length - recentVerbatimCount);
  const older = list.slice(0, cutoff);
  const recent = list.slice(cutoff);

  const olderLines = older.map((m, idx) => {
    const role = m.from === 'me' ? '用户' : (m.from || sourceAgentName);
    const oneLine = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const toolCount = Array.isArray(m.tools) && m.tools.length ? ` [调用 ${m.tools.length} 个工具]` : '';
    return `- Turn ${idx + 1} (${role})${toolCount}: ${oneLine}`;
  });

  const recentBlocks = recent.map(m => {
    const role = m.from === 'me' ? '用户' : (m.from || sourceAgentName);
    const txt = String(m.text || '').trim().slice(0, 720);
    return `[${role}]: ${txt}`;
  });

  return {
    northStarGoal,
    olderDigest: olderLines.join('\n'),
    recentVerbatim: recentBlocks.join('\n\n'),
    compactedTurns: older.length
  };
}

/**
 * Build a full 5-part structured cross-agent handoff / escalation prompt package.
 */
function buildStructuredHandoffPackage({
  sourceThreadId = '',
  sourceAgentName = '前序模型',
  targetAgentName = '接手主力',
  dir = '',
  title = '',
  messages = [],
  runtimeError = '',
  repoMemoryBlock = '',
  userInstruction = ''
} = {}) {
  const compacted = compactConversationHistory(messages, {
    recentVerbatimCount: 4,
    sourceAgentName
  });

  const msgTexts = (messages || []).map(m => m?.text || '');
  const failureSignals = extractFailureSignals(
    [runtimeError, ...msgTexts.slice(-6)],
    { maxLines: 7 }
  );
  const attemptedActions = extractAttemptedActions(messages, { maxItems: 10 });
  const gitSnap = dir ? captureGitWorkspaceSnapshot(dir) : null;

  let handoffDocSnippet = '';
  if (dir) {
    const handoffFile = path.join(dir, '.co_agents', 'HANDOFF.md');
    if (fs.existsSync(handoffFile)) {
      try {
        const rawHandoff = fs.readFileSync(handoffFile, 'utf8').trim();
        if (rawHandoff) {
          handoffDocSnippet = rawHandoff.length > 1500
            ? `...(前略)\n${rawHandoff.slice(-1400)}`
            : rawHandoff;
        }
      } catch {}
    }
  }

  const sections = [
    `# 跨模型任务接续（由 ${sourceAgentName || sourceThreadId} 升舱/转交至 ${targetAgentName}）`,
    `- 原任务标题：${title || sourceThreadId}`,
    `- 工作目录：${dir || '默认工作区'}`,
    repoMemoryBlock ? `\n${repoMemoryBlock}` : '',
    compacted.northStarGoal ? `\n## 1. 原始核心目标（North-Star Goal）\n${compacted.northStarGoal}` : '',
    gitSnap ? `\n## 2. 当前工作区代码现场（Live Git Snapshot）\n${gitSnap.summaryText}` : '',
    failureSignals.length
      ? `\n## 3. 提取的关键报错与阻塞信号（优先排查）\n${failureSignals.map(s => `- \`${s}\``).join('\n')}`
      : '',
    attemptedActions.length
      ? `\n## 4. 前序已执行动作轨迹（避免重复无效路径）\n${attemptedActions.map(a => `- ${a}`).join('\n')}`
      : '',
    handoffDocSnippet ? `\n## 5. 协同交接记录 (.co_agents/HANDOFF.md)\n${handoffDocSnippet}` : '',
    compacted.olderDigest ? `\n## 6. 早期轮次压缩轨迹（已压缩 ${compacted.compactedTurns} 轮）\n${compacted.olderDigest}` : '',
    `\n## 7. 最近核心对话上下文\n${compacted.recentVerbatim}`,
    `\n## 8. 最新接续指令\n${userInstruction || '请接手前序模型的进度，优先复核上述代码现场与报错阻塞点，避免重复前序死胡同，直接推进并收尾剩余任务。'}`
  ].filter(Boolean);

  return {
    prompt: sections.join('\n'),
    meta: {
      compactedTurns: compacted.compactedTurns,
      failureSignalCount: failureSignals.length,
      attemptedActionCount: attemptedActions.length,
      hasGitChanges: Boolean(gitSnap && !gitSnap.clean),
      patchArtifact: gitSnap?.patchArtifact || null
    }
  };
}

module.exports = {
  DEFAULT_OFFLOAD_THRESHOLD_CHARS,
  extractFailureSignals,
  extractAttemptedActions,
  offloadLargeOutput,
  captureGitWorkspaceSnapshot,
  compactConversationHistory,
  buildStructuredHandoffPackage
};
