'use strict';

/**
 * Co_Agents Native & Single-Session Completion Watcher
 * -------------------------------------------------------------------------
 * Detects genuine running/waiting -> idle completions across native desktop/CLI
 * sessions without backfilling historical sessions on startup:
 *  - First tick establishes baseline only (`seeded = true`, 0 notifications)
 *  - Filters out subordinate collab step sessions, internal triage, and Bots
 *  - Produces deterministic `turnId` fingerprints & structured deliverables
 */

const crypto = require('crypto');

function extractDeliverables({ text = '', dir = '', extraFiles = [], extraLinks = [], outputPath = '' } = {}) {
  const s = String(text || '');
  const links = [];
  const files = [];
  const pushUnique = (arr, val, max) => {
    const v = String(val || '').trim();
    if (v && !arr.includes(v) && arr.length < max) arr.push(v);
  };

  for (const l of (Array.isArray(extraLinks) ? extraLinks : [])) pushUnique(links, l, 8);
  const urlRe = /https?:\/\/[^\s)>"'`]+/gi;
  let m;
  while ((m = urlRe.exec(s)) !== null) {
    pushUnique(links, m[0].replace(/[.,;!?]+$/, ''), 8);
  }

  for (const f of (Array.isArray(extraFiles) ? extraFiles : [])) pushUnique(files, f, 12);
  const fileRe = /(?:file:\/\/)?((?:\/Users\/|~\/|\.?\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\.[a-zA-Z0-9]{1,8})/g;
  while ((m = fileRe.exec(s)) !== null) {
    const fp = m[1];
    if (fp && !fp.startsWith('http')) pushUnique(files, fp, 12);
  }

  return {
    ...(outputPath ? { outputPath } : {}),
    ...(dir && dir !== '~' ? { workspace: dir } : {}),
    files,
    links
  };
}

function getLatestAssistantMessage(detail) {
  const msgs = Array.isArray(detail?.messages) ? detail.messages : [];
  const peerMsgs = msgs.filter(m => m && m.from !== 'me' && String(m.text || '').trim());
  const latest = peerMsgs.length ? peerMsgs[peerMsgs.length - 1] : null;
  return {
    peerCount: peerMsgs.length,
    latestText: String(latest?.text || '').trim()
  };
}

function buildTurnId(threadId, { peerCount = 0, text = '', explicitTurnId = '' } = {}) {
  const cleanExplicit = String(explicitTurnId || '').trim();
  if (cleanExplicit) return cleanExplicit;
  const s = String(text || '').trim();
  const sample = `${threadId}|${peerCount}|${s.length}|${s.slice(0, 240)}|${s.slice(-240)}`;
  const hash = crypto.createHash('sha1').update(sample).digest('hex').slice(0, 12);
  return `turn_${peerCount}_${hash}`;
}

function createCompletionWatcher({
  listThreads,
  getThreadDetail,
  isSubordinate = () => false,
  saveFullOutput = null,
  onCompleted
}) {
  let seeded = false;
  let inFlight = false;
  const tracked = new Map(); // threadId -> { status, lastTurnId, sawActive, updatedAt }
  const emittedKeys = new Set();

  function markEmitted(threadId, turnId) {
    if (!threadId || !turnId) return;
    const key = `${threadId}::${turnId}`;
    emittedKeys.add(key);
    if (emittedKeys.size > 800) {
      const first = emittedKeys.values().next().value;
      if (first) emittedKeys.delete(first);
    }
    const prev = tracked.get(threadId);
    if (prev) prev.lastTurnId = turnId;
  }

  async function tick() {
    if (inFlight) return { seeded, emitted: [] };
    inFlight = true;
    const emitted = [];
    try {
      const threads = (await listThreads?.()) || [];
      const singles = threads.filter(t => t && t.type !== 'collab' && t.id);

      if (!seeded) {
        for (const t of singles) {
          if (isSubordinate(t)) continue;
          const isActive = t.status === 'running' || t.status === 'waiting';
          tracked.set(t.id, {
            status: t.status || 'idle',
            lastTurnId: '',
            sawActive: isActive,
            updatedAt: t.updatedAt || ''
          });
        }
        seeded = true;
        return { seeded: true, emitted };
      }

      for (const t of singles) {
        if (isSubordinate(t)) {
          tracked.delete(t.id);
          continue;
        }
        const prev = tracked.get(t.id);
        const curStatus = t.status || 'idle';
        const isActive = curStatus === 'running' || curStatus === 'waiting';

        if (!prev) {
          tracked.set(t.id, {
            status: curStatus,
            lastTurnId: '',
            sawActive: isActive,
            updatedAt: t.updatedAt || ''
          });
          continue;
        }

        if (isActive) {
          prev.status = curStatus;
          prev.sawActive = true;
          prev.updatedAt = t.updatedAt || prev.updatedAt;
          continue;
        }

        // Transitioned from active (running/waiting) to terminal idle/failed!
        if (prev.sawActive && (curStatus === 'idle' || curStatus === 'failed' || curStatus === 'done')) {
          prev.status = curStatus;
          prev.sawActive = false;
          prev.updatedAt = t.updatedAt || prev.updatedAt;

          const detail = (await getThreadDetail?.(t.id)) || t;
          if (!detail || isSubordinate(detail)) continue;

          const { peerCount, latestText } = getLatestAssistantMessage(detail);
          const runtimeError = String(detail.runtimeError || '').trim();
          const finalText = latestText || runtimeError || String(detail.preview || '').trim();
          if (!finalText) continue;

          const turnId = buildTurnId(t.id, { peerCount, text: finalText });
          const dedupKey = `${t.id}::${turnId}`;
          if (prev.lastTurnId === turnId || emittedKeys.has(dedupKey)) continue;

          prev.lastTurnId = turnId;
          emittedKeys.add(dedupKey);
          if (emittedKeys.size > 800) {
            const first = emittedKeys.values().next().value;
            if (first) emittedKeys.delete(first);
          }

          let outputPath = '';
          if (typeof saveFullOutput === 'function' && finalText.length > 600) {
            try {
              outputPath = saveFullOutput({ threadId: t.id, turnId, title: detail.title || t.title || t.id, text: finalText, dir: detail.dir || t.dir || '' }) || '';
            } catch {}
          }

          const agentId = Array.isArray(detail.agentIds) && detail.agentIds[0]
            ? detail.agentIds[0]
            : (Array.isArray(t.agentIds) && t.agentIds[0] ? t.agentIds[0] : (String(t.id).includes(':') ? String(t.id).split(':')[0] : ''));
          const ok = curStatus !== 'failed' && !(runtimeError && !latestText);
          const payload = {
            type: 'single_turn_completed',
            source: 'native_watcher',
            origin: detail.warRoomMeta?.origin || 'native',
            threadId: t.id,
            agentId,
            turnId,
            ok,
            title: detail.title || t.title || t.id,
            dir: detail.dir || t.dir || '',
            summary: finalText.slice(0, 1400),
            fullText: finalText,
            error: ok ? '' : (runtimeError || finalText.slice(0, 320)),
            deliverables: extractDeliverables({ text: finalText, dir: detail.dir || t.dir || '', outputPath }),
            ts: Date.now()
          };
          emitted.push(payload);
          await onCompleted?.(payload);
        }
      }
      return { seeded, emitted };
    } finally {
      inFlight = false;
    }
  }

  return {
    tick,
    markEmitted,
    isSeeded: () => seeded
  };
}

module.exports = {
  extractDeliverables,
  getLatestAssistantMessage,
  buildTurnId,
  createCompletionWatcher
};
