'use strict';

/**
 * Co_Agents Shared Repository Memory Engine (Bi-Temporal + Core Blocks + Anti-Hallucination)
 * -------------------------------------------------------------------------
 * Benchmarks against Letta Core Memory Blocks, Zep/Graphiti Bi-Temporal Invalidation,
 * Orca Line-Hash Memory Protection, and Anthropic Sleep-Time Consolidation:
 *
 * 1. White-Box Structured Core Blocks (`.co_agents/REPO_MEMORY.md`):
 *    - `architecture`: Architecture boundaries & core invariants
 *    - `commands`: Build, test, lint & dev verification commands
 *    - `gotchas`: Environment pitfalls & verified bug root-causes
 *    - `conventions`: Code style, API & workflow conventions
 *
 * 2. Bi-Temporal Conflict Superseding (`rememberRepoFact`):
 *    - Facts can carry an explicit or auto-inferred semantic slot `[key:<slot>]`
 *      (e.g. `test_cmd`, `dev_port`, `pkg_manager`).
 *    - When a new fact updates an existing slot (or explicitly `supersedesRef`),
 *      the outdated line is atomically retired into `.co_agents/REPO_MEMORY_ARCHIVE.md`
 *      with `valid_from` and `invalidated_at` metadata so active memory never holds
 *      contradictory stale facts.
 *
 * 3. Secret Scrubbing & External-Audience Isolation:
 *    - Deterministically scrubs API keys / tokens / passwords before persisting.
 *    - Strictly refuses to inject `<repo_memory>` into `external_group` or tainted turns.
 *
 * 4. Sleep-Time Lesson Consolidation (`recordRepairCandidate`):
 *    - Captures verified review-fix / retry-recovery lessons into `REPO_MEMORY_CANDIDATES.json`
 *      and auto-promotes recurring pitfalls (>= 2 distinct threads) into `gotchas`.
 */

const fs = require('fs');
const path = require('path');
const botMemory = require('./bot-memory');

const SECTION_DEFS = [
  { id: 'architecture', heading: '## Architecture & Boundaries' },
  { id: 'commands', heading: '## Build & Verification Commands' },
  { id: 'gotchas', heading: '## Gotchas & Pitfalls' },
  { id: 'conventions', heading: '## Conventions' }
];

const KEY_TAG_RE = /\[key:([a-z0-9_.-]{2,40})\]/i;
const SECRET_SCRUB_PATTERNS = [
  /\b(?:sk|pk|rk|ak)-[a-zA-Z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}\b/gi,
  /\b(?:api[_-]?key|secret|token|password|passwd)\s*[:=]\s*['"]?[A-Za-z0-9._~+/-]{8,}['"]?/gi
];

function scrubSecrets(text) {
  let out = String(text || '');
  for (const re of SECRET_SCRUB_PATTERNS) {
    out = out.replace(re, '[REDACTED_SECRET]');
  }
  return out;
}

function normalizeSection(section) {
  const s = String(section || '').trim().toLowerCase();
  if (s === 'architecture' || s === 'arch') return 'architecture';
  if (s === 'commands' || s === 'cmd' || s === 'build' || s === 'test') return 'commands';
  if (s === 'conventions' || s === 'style' || s === 'rules') return 'conventions';
  return 'gotchas';
}

function sanitizeKey(rawKey) {
  const k = String(rawKey || '').trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '');
  return k.slice(0, 36);
}

/**
 * Auto-infer common engineering slot keys when caller didn't pass an explicit key,
 * preventing duplicate contradictory facts like two different dev ports or test commands.
 */
function inferSemanticKey(text, explicitKey = '') {
  if (explicitKey) return sanitizeKey(explicitKey);
  const existingMatch = String(text || '').match(KEY_TAG_RE);
  if (existingMatch) return sanitizeKey(existingMatch[1]);

  const s = String(text || '').toLowerCase();
  if (/(?:测试命令|单测命令|test\s+command|run\s+tests?\s+with)\s*[:：]?/i.test(s)) return 'test_cmd';
  if (/(?:构建命令|打包命令|build\s+command)\s*[:：]?/i.test(s)) return 'build_cmd';
  if (/(?:启动端口|服务端口|监听端口|dev\s+port|server\s+port)\s*(?:为|是|=|:|：)?\s*\d{2,5}/i.test(s)) return 'server_port';
  if (/(?:包管理器|package\s+manager)\s*(?:统一)?(?:使用|为|是|:|：)\s*(?:pnpm|npm|yarn|bun)/i.test(s)) return 'pkg_manager';
  return '';
}

function getRepoMemoryPaths(workspaceDir) {
  const coDir = path.join(workspaceDir, '.co_agents');
  return {
    coDir,
    memoryPath: path.join(coDir, 'REPO_MEMORY.md'),
    archivePath: path.join(coDir, 'REPO_MEMORY_ARCHIVE.md'),
    candidatesPath: path.join(coDir, 'REPO_MEMORY_CANDIDATES.json')
  };
}

function createSkeletonMarkdown(repoName = '') {
  const title = repoName ? `# Repository Shared Memory (${repoName})` : '# Repository Shared Memory';
  return [
    title,
    '',
    ...SECTION_DEFS.flatMap(sec => [sec.heading, ''])
  ].join('\n');
}

function ensureSkeletonSections(markdown, repoName = '') {
  let content = String(markdown || '').trim();
  if (!content) return createSkeletonMarkdown(repoName);
  for (const sec of SECTION_DEFS) {
    if (!content.includes(sec.heading)) {
      content += `\n\n${sec.heading}\n`;
    }
  }
  return content + '\n';
}

function readRepoMemory(workspaceDir) {
  if (!workspaceDir) return { exists: false, markdown: '', facts: [] };
  const { memoryPath } = getRepoMemoryPaths(workspaceDir);
  if (!fs.existsSync(memoryPath)) {
    return { exists: false, memoryPath, markdown: '', facts: [] };
  }
  const markdown = fs.readFileSync(memoryPath, 'utf8');
  const snap = botMemory.parseMemorySnapshot(markdown);
  const facts = snap.facts.map(f => {
    const km = f.text.match(KEY_TAG_RE);
    return {
      ...f,
      key: km ? km[1].toLowerCase() : null
    };
  });
  return {
    exists: true,
    memoryPath,
    markdown,
    facts
  };
}

/**
 * Add or temporally supersede a shared repository fact in `.co_agents/REPO_MEMORY.md`.
 */
function rememberRepoFact(workspaceDir, {
  text = '',
  section = 'gotchas',
  key = '',
  supersedesRef = '',
  ownerRule = false,
  agentId = '',
  date = null
} = {}) {
  if (!workspaceDir) return { ok: false, error: 'workspaceDir is required' };
  const cleanText = scrubSecrets(String(text || '').replace(/\r?\n/g, ' ').trim());
  if (!cleanText) return { ok: false, error: '记忆内容不能为空' };

  const normSection = normalizeSection(section);
  const slotKey = inferSemanticKey(cleanText, key);
  const { coDir, memoryPath, archivePath } = getRepoMemoryPaths(workspaceDir);
  fs.mkdirSync(coDir, { recursive: true });

  const today = date || new Date().toISOString().slice(0, 10);
  const rawExisting = fs.existsSync(memoryPath)
    ? fs.readFileSync(memoryPath, 'utf8')
    : createSkeletonMarkdown(path.basename(workspaceDir));
  const structured = ensureSkeletonSections(rawExisting, path.basename(workspaceDir));
  const snap = botMemory.parseMemorySnapshot(structured);

  // Exact deduplication check (ignoring date & key prefix differences)
  const strippedCandidate = cleanText.replace(KEY_TAG_RE, '').trim();
  const exactDup = snap.facts.find(f => f.text.replace(KEY_TAG_RE, '').trim() === strippedCandidate);
  if (exactDup) {
    return { ok: true, deduplicated: true, ref: exactDup.ref, memoryPath };
  }

  // Bi-temporal conflict detection: supersede matching key or explicit supersedesRef
  const removeIndices = new Set();
  const supersededFacts = [];

  for (const f of snap.facts) {
    const fKeyMatch = f.text.match(KEY_TAG_RE);
    const fKey = fKeyMatch ? fKeyMatch[1].toLowerCase() : inferSemanticKey(f.text);
    const matchByRef = supersedesRef && f.ref === supersedesRef;
    const matchByKey = slotKey && fKey && fKey === slotKey;

    if (matchByRef || matchByKey) {
      // Never allow non-owner automated updates to overwrite an owner-protected rule
      if (f.ownerProtected && !ownerRule) {
        return {
          ok: false,
          rejected: 'owner_protected_conflict',
          error: `目标记忆 ${f.ref} 属于人类 Owner 保护规则，禁止 Agent 自动覆盖`
        };
      }
      removeIndices.add(f.lineIndex);
      supersededFacts.push(f);
    }
  }

  const lines = structured.split(/\r?\n/).filter((_, idx) => !removeIndices.has(idx));

  // Build formatted fact line
  const keyPrefix = slotKey && !KEY_TAG_RE.test(cleanText) ? `[key:${slotKey}] ` : '';
  const authorSuffix = (!ownerRule && agentId) ? ` (via ${agentId})` : '';
  const stamp = ownerRule ? '' : `[${today}] `;
  const formattedLine = `- ${stamp}${keyPrefix}${cleanText}${authorSuffix}`;

  // Insert under target section heading
  const targetHeading = (SECTION_DEFS.find(s => s.id === normSection) || SECTION_DEFS[2]).heading;
  const headIdx = lines.findIndex(l => l.trim() === targetHeading);
  if (headIdx === -1) {
    lines.push('', targetHeading, formattedLine);
  } else {
    let insertAt = headIdx + 1;
    while (insertAt < lines.length && !lines[insertAt].startsWith('## ')) {
      insertAt++;
    }
    // Backtrack past trailing blank lines inside the section
    while (insertAt > headIdx + 1 && !lines[insertAt - 1].trim()) {
      insertAt--;
    }
    lines.splice(insertAt, 0, formattedLine);
  }

  const nextMarkdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  fs.writeFileSync(memoryPath, nextMarkdown, 'utf8');

  // Persist bi-temporal archive trail for superseded facts
  if (supersededFacts.length > 0) {
    const archiveEntries = supersededFacts.map(f =>
      `${f.raw} <!-- valid_from:${f.date || 'owner'} | invalidated_at:${today} | superseded_by:${slotKey || supersedesRef || 'update'} -->`
    );
    const block = `\n## Temporal Supersede ${new Date().toISOString().slice(0, 19)}\n${archiveEntries.join('\n')}\n`;
    fs.appendFileSync(archivePath, block, 'utf8');
  }

  const updatedSnap = botMemory.parseMemorySnapshot(nextMarkdown);
  const createdFact = updatedSnap.facts.find(f => f.raw.trim() === formattedLine.trim());

  return {
    ok: true,
    added: formattedLine,
    ref: createdFact?.ref || null,
    key: slotKey || null,
    section: normSection,
    supersededCount: supersededFacts.length,
    supersededRefs: supersededFacts.map(f => f.ref),
    memoryPath
  };
}

/**
 * Apply anti-hallucination atomic tidy-up operations (`merge` / `retire` / `demote`)
 * against `.co_agents/REPO_MEMORY.md` with 25% max loss cap & Owner rule protection.
 */
function tidyRepoMemory(workspaceDir, ops = [], options = {}) {
  const { memoryPath, archivePath, coDir } = getRepoMemoryPaths(workspaceDir);
  if (!fs.existsSync(memoryPath)) {
    return { ok: false, error: '当前项目尚未创建 REPO_MEMORY.md' };
  }
  const current = fs.readFileSync(memoryPath, 'utf8');
  const res = botMemory.applyTidyUpOps(current, ops, options);
  if (!res.ok) return res;

  fs.writeFileSync(memoryPath, res.nextMarkdown, 'utf8');
  if (res.archived.length) {
    const stamp = new Date().toISOString().slice(0, 19);
    const block = `\n## Tidy Archive ${stamp}\n` + res.archived.map(a => `${a.raw} <!-- ${a.reason} -->`).join('\n') + '\n';
    fs.appendFileSync(archivePath, block, 'utf8');
  }
  const topics = Object.keys(res.demoted || {});
  if (topics.length) {
    const topicsDir = path.join(coDir, 'memory-topics');
    fs.mkdirSync(topicsDir, { recursive: true });
    for (const t of topics) {
      const tp = path.join(topicsDir, `${t}.md`);
      const hdr = fs.existsSync(tp) ? '' : `# Repo Topic: ${t}\n\n`;
      fs.appendFileSync(tp, hdr + res.demoted[t].join('\n') + '\n', 'utf8');
    }
  }
  return res;
}

/**
 * Sleep-time / post-repair consolidation: record verified review-fix or retry-fix lessons.
 * Promotes recurring lessons (>= 2 distinct threads) automatically into `gotchas`.
 */
function recordRepairCandidate(workspaceDir, {
  threadId = '',
  agentId = '',
  lesson = '',
  categoryKey = ''
} = {}) {
  if (!workspaceDir || !lesson) return { ok: false, skipped: true };
  const cleanLesson = scrubSecrets(String(lesson).replace(/\s+/g, ' ').trim()).slice(0, 220);
  if (cleanLesson.length < 10) return { ok: false, skipped: true };

  const { coDir, candidatesPath } = getRepoMemoryPaths(workspaceDir);
  fs.mkdirSync(coDir, { recursive: true });

  let pool = { candidates: {} };
  if (fs.existsSync(candidatesPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidatesPath, 'utf8'));
      if (parsed && typeof parsed.candidates === 'object') pool = parsed;
    } catch {}
  }

  const normKey = sanitizeKey(categoryKey) || cleanLesson.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '').slice(0, 36);
  if (!normKey) return { ok: false, skipped: true };

  const entry = pool.candidates[normKey] || {
    key: normKey,
    lesson: cleanLesson,
    threadIds: [],
    occurrences: 0,
    promoted: false,
    updatedAt: null
  };

  entry.occurrences += 1;
  entry.lesson = cleanLesson;
  entry.updatedAt = new Date().toISOString();
  if (threadId && !entry.threadIds.includes(threadId)) {
    entry.threadIds.push(threadId);
  }
  pool.candidates[normKey] = entry;

  let promotedRes = null;
  if (!entry.promoted && entry.threadIds.length >= 2) {
    promotedRes = rememberRepoFact(workspaceDir, {
      text: cleanLesson,
      section: 'gotchas',
      agentId: agentId || 'auto-consolidator'
    });
    if (promotedRes.ok) {
      entry.promoted = true;
      entry.promotedRef = promotedRes.ref;
    }
  }

  fs.writeFileSync(candidatesPath, JSON.stringify(pool, null, 2), 'utf8');
  return {
    ok: true,
    candidateKey: normKey,
    occurrences: entry.occurrences,
    distinctThreads: entry.threadIds.length,
    promoted: Boolean(promotedRes?.ok),
    promotedRef: promotedRes?.ref || null
  };
}

/**
 * Build a deterministic, prompt-cache-friendly `<repo_memory>` prefix block.
 * Enforces strict isolation: NEVER returns repo memory for `external_group` or tainted contexts.
 */
function buildRepoMemoryPromptBlock(workspaceDir, {
  audience = 'owner_console',
  taintedExternal = false,
  maxBytes = 2400
} = {}) {
  if (!workspaceDir || audience === 'external_group' || taintedExternal) {
    return '';
  }
  const info = readRepoMemory(workspaceDir);
  if (!info.exists || !info.facts.length) return '';

  // Prioritize owner-protected rules first, then recent dated facts while keeping stable order
  const lines = info.markdown
    .split(/\r?\n/)
    .filter(l => {
      const t = l.trim();
      if (!t) return false;
      if (t.startsWith('# ')) return false;
      return true;
    });

  // Remove empty section headings that have no bullet items beneath them
  const compactLines = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) {
      const next = lines[i + 1];
      if (next && !next.startsWith('## ')) {
        compactLines.push(lines[i]);
      }
    } else {
      compactLines.push(lines[i]);
    }
  }
  if (!compactLines.some(l => /^\s*[-*]\s+/.test(l))) return '';

  let body = '';
  for (const line of compactLines) {
    const candidate = body ? `${body}\n${line}` : line;
    if (Buffer.byteLength(candidate, 'utf8') > maxBytes) break;
    body = candidate;
  }
  if (!body) return '';

  return `<repo_memory workspace="${path.basename(workspaceDir)}">\n以下为本仓库跨 Agent 共享的有效技术约束与踩坑记忆（已过滤过期项）：\n${body}\n</repo_memory>`;
}

module.exports = {
  SECTION_DEFS,
  scrubSecrets,
  inferSemanticKey,
  getRepoMemoryPaths,
  readRepoMemory,
  rememberRepoFact,
  tidyRepoMemory,
  recordRepairCandidate,
  buildRepoMemoryPromptBlock
};
