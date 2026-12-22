'use strict';

/**
 * Co_Agents Idle Agent Process Hibernation Manager (adapted from stablyai/orca hibernation.mdx)
 * Quietly stops idle resumable background agent processes (ACP / Codex App-Server) after an
 * inactivity window to save RAM/CPU, and lets the next message transparently relaunch & resume.
 *
 * Safety invariants (ALL must hold before hibernating any client):
 * 1. Hibernation enabled & process is running & protocol is resumable
 * 2. activeTurns === 0 (no turn in flight)
 * 3. pendingInteractions === 0 (no approval / question waiting on user)
 * 4. No active broker stream for that agent
 * 5. No unsettled collab step (active or blocked) owned by that agent
 * 6. Idle duration >= idleMinutes (default 30 min)
 */

const broker = require('./interactive-broker');

class HibernationManager {
  constructor() {
    this.enabled = true;
    this.idleMinutes = 30;
    this.timer = null;
    this.history = []; // last 20 hibernation records
    this.getClientsFn = () => [];
    this.getCollabThreadsFn = () => [];
    this.onHibernate = null;
  }

  configure({ enabled, idleMinutes, getClients, getCollabThreads, onHibernate } = {}) {
    if (typeof enabled === 'boolean') this.enabled = enabled;
    if (typeof idleMinutes === 'number' && idleMinutes >= 1 && idleMinutes <= 1440) {
      this.idleMinutes = Math.round(idleMinutes);
    }
    if (typeof getClients === 'function') this.getClientsFn = getClients;
    if (typeof getCollabThreads === 'function') this.getCollabThreadsFn = getCollabThreads;
    if (typeof onHibernate === 'function') this.onHibernate = onHibernate;
  }

  evaluateClient(client, now = Date.now()) {
    const info = client.getLifecycleInfo ? client.getLifecycleInfo() : null;
    if (!info) return { eligible: false, reason: 'no_lifecycle_info', info: null };
    if (!info.running) return { eligible: false, reason: 'not_running', info };
    if (!info.resumable) return { eligible: false, reason: 'not_resumable', info };
    if (info.activeTurns > 0) return { eligible: false, reason: 'active_turns', info };
    if (info.pendingInteractions > 0) return { eligible: false, reason: 'pending_interactions', info };

    // Check broker active streams
    for (const tid of broker.streams.keys()) {
      if (tid.startsWith(`${info.agentType}:`)) {
        return { eligible: false, reason: 'active_stream', info };
      }
    }

    // Check unsettled collab steps
    const collabThreads = this.getCollabThreadsFn() || [];
    for (const t of collabThreads) {
      for (const s of t.steps || []) {
        if ((s.state === 'active' || s.state === 'blocked') && (s.agentId === info.agentType || s.agentId?.startsWith(info.agentType))) {
          return { eligible: false, reason: 'unsettled_collab_step', info };
        }
      }
    }

    const idleMs = info.lastActivityAt ? Math.max(0, now - info.lastActivityAt) : 0;
    const thresholdMs = this.idleMinutes * 60 * 1000;
    if (idleMs < thresholdMs) {
      return { eligible: false, reason: 'below_idle_window', idleMs, remainingMs: thresholdMs - idleMs, info };
    }
    return { eligible: true, reason: 'idle_window_exceeded', idleMs, info };
  }

  sweepNow({ forceIdle = false } = {}) {
    const now = Date.now();
    const clients = this.getClientsFn() || [];
    const results = [];

    for (const client of clients) {
      const evalRes = this.evaluateClient(client, now);
      const canHibernate = evalRes.eligible || (forceIdle && evalRes.reason === 'below_idle_window');
      if (canHibernate) {
        const res = client.shutdown ? client.shutdown('hibernated') : { ok: false, stopped: false };
        if (res.stopped) {
          const rec = {
            agentType: evalRes.info.agentType,
            displayName: evalRes.info.displayName,
            pid: evalRes.info.pid,
            idleSeconds: Math.round((evalRes.idleMs || 0) / 1000),
            hibernatedAt: new Date(now).toISOString()
          };
          this.history.unshift(rec);
          this.history = this.history.slice(0, 20);
          this.onHibernate?.(rec);
          results.push({ ...rec, action: 'hibernated' });
          continue;
        }
      }
      results.push({
        agentType: evalRes.info?.agentType || 'unknown',
        running: Boolean(evalRes.info?.running),
        action: 'kept',
        reason: evalRes.reason
      });
    }
    return results;
  }

  start(intervalMs = 2 * 60 * 1000) {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!this.enabled) return;
      try { this.sweepNow({ forceIdle: false }); } catch {}
    }, intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    const now = Date.now();
    const clients = (this.getClientsFn() || []).map(c => {
      const ev = this.evaluateClient(c, now);
      return {
        ...(ev.info || {}),
        eligibleForHibernation: ev.eligible,
        gateReason: ev.reason,
        idleSeconds: ev.info?.lastActivityAt ? Math.round((now - ev.info.lastActivityAt) / 1000) : 0
      };
    });
    return {
      enabled: this.enabled,
      idleMinutes: this.idleMinutes,
      clients,
      recentHibernations: this.history
    };
  }
}

module.exports = new HibernationManager();
