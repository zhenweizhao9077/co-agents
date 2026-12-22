'use strict';

/**
 * Co_Agents Auditable Anti-Hallucination Bot Memory Engine
 * Adapted directly from stablyai/orca src/main/bots/bot-memory-ops.ts:
 * - Addresses MEMORY.md lines via `L<n>#<4-hex-sha256>` refs so an LLM never rewrites the whole file blindly
 * - Supports only structural atomic ops: `merge` (keep exact line), `retire` (archive), `demote` (move to topic file)
 * - Enforces TIDY_UP_OPS_MAX_LOSS = 0.25 (at most 25% of facts may leave MEMORY.md per run)
 * - Strictly protects undated owner rules & explicit `[owner]` / `[keep]` / directive lines from any mutation
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TIDY_UP_OPS_MAX_LOSS = 0.25;
const FACT_LINE_RE = /^(\s*[-*]\s+)(.+)$/;
const DATE_PREFIX_RE = /^\[?(\d{4}-\d{2}-\d{2})\]?\s*/;
const OWNER_MARKER_RE = /(?:\[(?:owner|keep|rule|pinned)\]|(?:永远|严禁|禁止|必须|绝不|never|must not|always\s+ask|do\s+not))/i;

function shortHash(rawLine) {
  return crypto.createHash('sha256').update(String(rawLine || '').trimEnd()).digest('hex').slice(0, 4);
}

function isProtectedMemoryLine(fact) {
  if (!fact) return true;
  // Undated lines belong to the human owner and are never touched by automated tidy-up
  if (!fact.date) return true;
  return OWNER_MARKER_RE.test(fact.text);
}

function parseMemorySnapshot(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const facts = [];
  let factIdx = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const m = raw.match(FACT_LINE_RE);
    if (!m) continue;
    factIdx++;
    const body = m[2].trim();
    const dm = body.match(DATE_PREFIX_RE);
    const date = dm ? dm[1] : null;
    const text = dm ? body.slice(dm[0].length).trim() : body;
    const ref = `L${factIdx}#${shortHash(raw)}`;
    const fact = { lineIndex: i, ref, raw, date, text };
    fact.ownerProtected = isProtectedMemoryLine(fact);
    facts.push(fact);
  }
  return { lines, facts };
}

function formatSnapshotForPrompt(markdown) {
  const { facts } = parseMemorySnapshot(markdown);
  return facts
    .map(f => `${f.ref} ${f.raw.trim()}${f.ownerProtected ? "  [keep: owner's decision]" : ''}`)
    .join('\n');
}

function sanitizeTopicName(topic) {
  const s = String(topic || 'general').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s.slice(0, 48) || 'general';
}

/**
 * Validate and apply atomic tidy-up operations against a MEMORY.md snapshot.
 * Invalid or protected-line ops are skipped individually; exceeding the 25% loss cap rejects the whole batch.
 */
function applyTidyUpOps(markdown, ops = [], { maxLoss = TIDY_UP_OPS_MAX_LOSS } = {}) {
  const { lines, facts } = parseMemorySnapshot(markdown);
  const byRef = new Map(facts.map(f => [f.ref, f]));
  const usedRefs = new Set();
  const removeLineIndices = new Set();
  const archived = []; // { raw, reason }
  const demoted = new Map(); // topic -> raw[]
  const applied = [];
  const skipped = [];

  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== 'object') {
      skipped.push('无效操作对象');
      continue;
    }

    if (op.op === 'retire') {
      const target = byRef.get(op.line);
      if (!target) {
        skipped.push(`retire 跳过：未找到或哈希不匹配 (${op.line})`);
        continue;
      }
      if (usedRefs.has(target.ref)) {
        skipped.push(`retire 跳过：行 ${target.ref} 已被其他操作引用`);
        continue;
      }
      if (target.ownerProtected) {
        skipped.push(`retire 跳过：${target.ref} 属于 Owner 保护规则，禁止自动化移除`);
        continue;
      }
      const validReasons = ['stale', 'done', 'wrong', 'not-a-lesson'];
      const reason = validReasons.includes(op.reason) ? op.reason : 'stale';
      usedRefs.add(target.ref);
      removeLineIndices.add(target.lineIndex);
      archived.push({ raw: target.raw, reason: `retire:${reason}` });
      applied.push({ op: 'retire', line: target.ref, reason });
      continue;
    }

    if (op.op === 'merge') {
      const refs = Array.isArray(op.lines) ? op.lines : [];
      if (refs.length < 2 || refs.length > 8 || !refs.includes(op.keep)) {
        skipped.push(`merge 跳过：参数不合法（需 2~8 行且 keep 必须在 lines 中）`);
        continue;
      }
      const resolved = refs.map(r => byRef.get(r)).filter(Boolean);
      if (resolved.length !== refs.length) {
        skipped.push(`merge 跳过：部分行引用不存在或哈希不匹配`);
        continue;
      }
      if (resolved.some(f => usedRefs.has(f.ref))) {
        skipped.push(`merge 跳过：包含已操作的行`);
        continue;
      }
      const toRemove = resolved.filter(f => f.ref !== op.keep);
      if (toRemove.some(f => f.ownerProtected)) {
        skipped.push(`merge 跳过：待归档行包含 Owner 保护规则`);
        continue;
      }
      for (const f of resolved) usedRefs.add(f.ref);
      for (const f of toRemove) {
        removeLineIndices.add(f.lineIndex);
        archived.push({ raw: f.raw, reason: `merged_into:${op.keep}` });
      }
      applied.push({ op: 'merge', keep: op.keep, archivedCount: toRemove.length });
      continue;
    }

    if (op.op === 'demote') {
      const refs = Array.isArray(op.lines) ? op.lines : [];
      const topic = sanitizeTopicName(op.topic);
      if (!refs.length) {
        skipped.push('demote 跳过：缺少目标行列表');
        continue;
      }
      const resolved = refs.map(r => byRef.get(r)).filter(Boolean);
      if (resolved.length !== refs.length) {
        skipped.push(`demote 跳过：部分行引用不存在或哈希不匹配`);
        continue;
      }
      if (resolved.some(f => usedRefs.has(f.ref) || f.ownerProtected)) {
        skipped.push(`demote 跳过：包含已操作行或 Owner 保护规则`);
        continue;
      }
      for (const f of resolved) {
        usedRefs.add(f.ref);
        removeLineIndices.add(f.lineIndex);
        if (!demoted.has(topic)) demoted.set(topic, []);
        demoted.get(topic).push(f.raw);
      }
      applied.push({ op: 'demote', topic, count: resolved.length });
      continue;
    }

    skipped.push(`未知操作类型：${op.op}`);
  }

  // Enforce 25% loss cap invariant
  const totalFacts = facts.length;
  const lossRatio = totalFacts > 0 ? removeLineIndices.size / totalFacts : 0;
  if (totalFacts > 0 && removeLineIndices.size > 0 && lossRatio > maxLoss) {
    return {
      ok: false,
      rejected: 'loss_cap_exceeded',
      error: `本轮拟移除 ${removeLineIndices.size}/${totalFacts} 行（${Math.round(lossRatio * 100)}%），超过安全上限 ${Math.round(maxLoss * 100)}%，已拒绝写入以防记忆丢失。`,
      nextMarkdown: markdown,
      applied: [],
      skipped,
      archived: [],
      demoted: {}
    };
  }

  const nextLines = lines.filter((_, idx) => !removeLineIndices.has(idx));
  const demotedObj = {};
  for (const [k, v] of demoted.entries()) demotedObj[k] = v;

  return {
    ok: true,
    nextMarkdown: nextLines.join('\n'),
    removedCount: removeLineIndices.size,
    totalFacts,
    lossRatio,
    applied,
    skipped,
    archived,
    demoted: demotedObj
  };
}

function appendMemoryFact(memoryFilePath, text, { date = null, ownerRule = false } = {}) {
  const clean = String(text || '').replace(/\r?\n/g, ' ').trim();
  if (!clean) return { ok: false, error: '记忆内容不能为空' };
  const existing = fs.existsSync(memoryFilePath) ? fs.readFileSync(memoryFilePath, 'utf8') : '# MEMORY\n\n';
  if (existing.includes(clean)) {
    return { ok: true, deduplicated: true };
  }
  const stamp = ownerRule ? '' : `[${date || new Date().toISOString().slice(0, 10)}] `;
  const line = `- ${stamp}${clean}\n`;
  const sep = existing.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(memoryFilePath, existing + sep + line, 'utf8');
  return { ok: true, added: line.trim() };
}

function persistTidyUpResult(botDir, result) {
  if (!result.ok) return result;
  const memPath = path.join(botDir, 'MEMORY.md');
  fs.writeFileSync(memPath, result.nextMarkdown, 'utf8');

  if (result.archived.length) {
    const archivePath = path.join(botDir, 'MEMORY_ARCHIVE.md');
    const stamp = new Date().toISOString().slice(0, 19);
    const block = `\n## Archive ${stamp}\n` + result.archived.map(a => `${a.raw} <!-- ${a.reason} -->`).join('\n') + '\n';
    fs.appendFileSync(archivePath, block, 'utf8');
  }

  const topics = Object.keys(result.demoted || {});
  if (topics.length) {
    const topicsDir = path.join(botDir, 'topics');
    fs.mkdirSync(topicsDir, { recursive: true });
    for (const topic of topics) {
      const tp = path.join(topicsDir, `${topic}.md`);
      const header = fs.existsSync(tp) ? '' : `# Topic: ${topic}\n\n`;
      fs.appendFileSync(tp, header + result.demoted[topic].join('\n') + '\n', 'utf8');
    }
  }
  return result;
}

module.exports = {
  TIDY_UP_OPS_MAX_LOSS,
  shortHash,
  isProtectedMemoryLine,
  parseMemorySnapshot,
  formatSnapshotForPrompt,
  applyTidyUpOps,
  appendMemoryFact,
  persistTidyUpResult
};
