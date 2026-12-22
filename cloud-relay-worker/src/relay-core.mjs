/**
 * Co_Agents Portable E2EE Cloud Relay Core (Web Standard Request/Response)
 * -------------------------------------------------------------------------
 * Shared zero-dependency state machine used by both:
 *  1) Cloudflare Worker + Durable Object (`src/worker.ts`) — serverless global HTTPS (`*.workers.dev`)
 *  2) Standalone Node/Docker Relay (`node-server.mjs`) — 1-file self-hosted relay on any VPS
 *
 * Protocol-compatible with `hub/relay-worker.js` and `hub/e2ee.js` (AES-256-GCM + HKDF-SHA256).
 * When E2EE is enabled, snapshots and command results remain opaque encrypted envelopes in transit
 * and in relay memory; the relay never possesses the decryption key.
 */

import { OFFICE_STYLE_CSS, OFFICE_APP_JS } from './office-bundle.generated.mjs';

const LEASE_MS = 45_000;
const CMD_TTL_MS = 90_000;
const TICKET_TTL_MS = 10 * 60_000;

function randomHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

function jsonResp(status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

function extractApiKey(req, url) {
  const auth = req.headers.get('authorization') || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const hdr = req.headers.get('x-api-key');
  if (hdr) return hdr.trim();
  const cookie = req.headers.get('cookie') || '';
  const m = cookie.match(/co_relay_key=([^;]+)/);
  if (m) return decodeURIComponent(m[1]);
  return (url.searchParams.get('key') || '').trim();
}

export function createRelayHub({ apiKey = '' } = {}) {
  const tickets = new Map();  // ticket -> { createdAt, expiresAt }
  const machines = new Map(); // machineId -> { machineId, machineName, machineSecret, pairedAt, lastSeenAt, version, snapshot }
  const commands = new Map(); // commandId -> { id, machineId, method, path, body, status, leaseToken, leaseExpiresAt, expiresAt, result, error, waiters: [] }
  const pollWaiters = new Map(); // machineId -> Set<() => void>

  function requireApiKey(req, url) {
    const expected = String(apiKey || '').trim();
    if (!expected) return null; // open dev mode if no key configured
    const got = extractApiKey(req, url);
    if (!got || got !== expected) {
      return jsonResp(401, { ok: false, message: 'Invalid or missing Relay API Key' });
    }
    return null;
  }

  function wakePollers(machineId) {
    const set = pollWaiters.get(machineId);
    if (!set) return;
    pollWaiters.delete(machineId);
    for (const fn of set) {
      try { fn(); } catch {}
    }
  }

  function leasePendingCommands(machineId, maxCommands = 5) {
    const now = Date.now();
    const out = [];
    for (const cmd of commands.values()) {
      if (out.length >= maxCommands) break;
      if (cmd.machineId !== machineId) continue;
      if (cmd.expiresAt <= now) {
        if (cmd.status === 'pending' || cmd.status === 'leased') {
          cmd.status = 'expired';
          for (const w of cmd.waiters.splice(0)) w({ ok: false, status: 410, error: 'Command expired before machine pickup' });
        }
        continue;
      }
      if (cmd.status === 'pending' || (cmd.status === 'leased' && cmd.leaseExpiresAt <= now)) {
        cmd.status = 'leased';
        cmd.leaseToken = randomHex(32);
        cmd.leaseExpiresAt = now + LEASE_MS;
        out.push({
          id: cmd.id,
          machineId: cmd.machineId,
          method: cmd.method,
          path: cmd.path,
          body: cmd.body,
          leaseToken: cmd.leaseToken,
          leaseExpiresAt: cmd.leaseExpiresAt,
          expiresAt: cmd.expiresAt
        });
      }
    }
    return out;
  }

  async function handleRequest(req) {
    const url = new URL(req.url);
    const { pathname } = url;

    if (req.method === 'GET' && pathname === '/healthz') {
      return jsonResp(200, { ok: true, machines: machines.size, ts: Date.now() });
    }

    if (req.method === 'GET' && pathname === '/style.css') {
      return new Response(OFFICE_STYLE_CSS, {
        status: 200,
        headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }
      });
    }

    if (req.method === 'GET' && pathname === '/office-app.js') {
      return new Response(OFFICE_APP_JS, {
        status: 200,
        headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' }
      });
    }

    // Machine-side endpoints (called by `hub/relay-worker.js`)
    if (req.method === 'POST' && pathname === '/openapi/relay/machine/pair') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const body = await req.json().catch(() => ({}));
      const ticket = String(body.ticket || '').trim();
      const machineSecret = String(body.machineSecret || '').trim();
      const machineName = String(body.machineName || 'Local-Host').trim().slice(0, 64);
      const tRec = tickets.get(ticket);
      if (!tRec || tRec.expiresAt < Date.now()) {
        return jsonResp(400, { ok: false, message: 'Invalid or expired pairing ticket' });
      }
      if (machineSecret.length < 32) {
        return jsonResp(400, { ok: false, message: 'machineSecret too short' });
      }
      tickets.delete(ticket);
      const machineId = `mac_${randomHex(8)}`;
      const pairedAt = Date.now();
      machines.set(machineId, {
        machineId,
        machineName,
        machineSecret,
        pairedAt,
        lastSeenAt: pairedAt,
        version: '2.2.0',
        snapshot: null
      });
      return jsonResp(200, { ok: true, machineId, machineName, pairedAt });
    }

    if (req.method === 'POST' && pathname === '/openapi/relay/machine/heartbeat') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const body = await req.json().catch(() => ({}));
      const m = machines.get(String(body.machineId || ''));
      const secret = req.headers.get('x-coagents-machine-secret') || '';
      if (!m || !secret || secret !== m.machineSecret) {
        return jsonResp(403, { ok: false, message: 'Unknown machine or invalid machine secret' });
      }
      m.lastSeenAt = Date.now();
      m.version = String(body.version || '2.2.0');
      m.snapshot = body.snapshot ?? null;
      return jsonResp(200, { ok: true, serverTime: Date.now() });
    }

    if (req.method === 'POST' && pathname === '/openapi/relay/machine/poll') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const body = await req.json().catch(() => ({}));
      const machineId = String(body.machineId || '');
      const m = machines.get(machineId);
      const secret = req.headers.get('x-coagents-machine-secret') || '';
      if (!m || !secret || secret !== m.machineSecret) {
        return jsonResp(403, { ok: false, message: 'Unknown machine or invalid machine secret' });
      }
      m.lastSeenAt = Date.now();
      const maxCmds = Math.max(1, Math.min(10, Number(body.maxCommands) || 5));
      let batch = leasePendingCommands(machineId, maxCmds);
      const holdMs = Number(body.holdMs ?? 15000);

      if (!batch.length && holdMs > 0) {
        await new Promise(resolve => {
          const timer = setTimeout(() => {
            pollWaiters.get(machineId)?.delete(onWake);
            resolve();
          }, Math.min(18000, holdMs));
          function onWake() {
            clearTimeout(timer);
            resolve();
          }
          if (!pollWaiters.has(machineId)) pollWaiters.set(machineId, new Set());
          pollWaiters.get(machineId).add(onWake);
        });
        batch = leasePendingCommands(machineId, maxCmds);
      }

      return jsonResp(200, { ok: true, serverTime: Date.now(), commands: batch });
    }

    if (req.method === 'POST' && pathname === '/openapi/relay/machine/result') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const body = await req.json().catch(() => ({}));
      const m = machines.get(String(body.machineId || ''));
      const secret = req.headers.get('x-coagents-machine-secret') || '';
      if (!m || !secret || secret !== m.machineSecret) {
        return jsonResp(403, { ok: false, message: 'Unknown machine or invalid machine secret' });
      }
      const cmd = commands.get(String(body.commandId || ''));
      if (!cmd || cmd.machineId !== m.machineId) {
        return jsonResp(404, { ok: false, message: 'Command not found' });
      }
      if (cmd.leaseToken !== body.leaseToken && cmd.status !== 'succeeded') {
        return jsonResp(409, { ok: false, message: 'Lease token mismatch' });
      }
      cmd.status = String(body.status || 'succeeded');
      cmd.result = body.result;
      cmd.error = body.error || null;
      for (const w of cmd.waiters.splice(0)) {
        w({ ok: cmd.status === 'succeeded', status: cmd.status === 'succeeded' ? 200 : 502, result: cmd.result, error: cmd.error });
      }
      return jsonResp(200, { ok: true });
    }

    // Browser / Mobile Workbench endpoints
    if (req.method === 'POST' && pathname === '/api/relay/ticket') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const ticket = `pair_${randomHex(12)}`;
      const expiresAt = Date.now() + TICKET_TTL_MS;
      tickets.set(ticket, { createdAt: Date.now(), expiresAt });
      return jsonResp(200, { ok: true, ticket, expiresAt });
    }

    if (req.method === 'GET' && pathname === '/api/relay/machines') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const list = Array.from(machines.values()).map(m => ({
        machineId: m.machineId,
        machineName: m.machineName,
        pairedAt: m.pairedAt,
        lastSeenAt: m.lastSeenAt,
        online: Date.now() - m.lastSeenAt < 35_000,
        version: m.version,
        e2ee: Boolean(m.snapshot && m.snapshot.__e2ee === 'v1')
      }));
      return jsonResp(200, { ok: true, machines: list });
    }

    if (req.method === 'GET' && pathname === '/api/relay/snapshot') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const requestedId = url.searchParams.get('machineId') || '';
      const m = requestedId ? machines.get(requestedId) : Array.from(machines.values())[0];
      if (!m) return jsonResp(404, { ok: false, message: 'No paired machine yet' });
      return jsonResp(200, {
        ok: true,
        machineId: m.machineId,
        machineName: m.machineName,
        lastSeenAt: m.lastSeenAt,
        online: Date.now() - m.lastSeenAt < 35_000,
        version: m.version,
        snapshot: m.snapshot
      });
    }

    if (req.method === 'POST' && pathname === '/api/relay/command') {
      const authErr = requireApiKey(req, url);
      if (authErr) return authErr;
      const body = await req.json().catch(() => ({}));
      const m = body.machineId ? machines.get(String(body.machineId)) : Array.from(machines.values())[0];
      if (!m) return jsonResp(404, { ok: false, message: 'Target machine not paired' });

      const id = String(body.commandId || `cmd_${randomHex(10)}`);
      let cmd = commands.get(id);
      if (!cmd) {
        const now = Date.now();
        cmd = {
          id,
          machineId: m.machineId,
          method: String(body.method || 'GET').toUpperCase(),
          path: String(body.path || '/api/bootstrap'),
          body: body.body ?? null,
          status: 'pending',
          leaseToken: '',
          leaseExpiresAt: 0,
          expiresAt: now + CMD_TTL_MS,
          result: null,
          error: null,
          waiters: []
        };
        commands.set(id, cmd);
        wakePollers(m.machineId);
      } else if (cmd.status === 'succeeded' || cmd.status === 'failed' || cmd.status === 'indeterminate') {
        return jsonResp(200, { ok: cmd.status === 'succeeded', commandId: cmd.id, status: cmd.status, result: cmd.result, error: cmd.error });
      }

      const outcome = await new Promise(resolve => {
        const timer = setTimeout(() => resolve({ ok: false, status: 504, error: 'Relay command timed out waiting for local machine' }), 25_000);
        cmd.waiters.push(res => {
          clearTimeout(timer);
          resolve(res);
        });
      });

      return jsonResp(outcome.status === 504 ? 504 : 200, {
        ok: outcome.ok,
        commandId: cmd.id,
        status: cmd.status,
        result: outcome.result,
        error: outcome.error || null
      });
    }

    if (req.method === 'GET' && pathname === '/') {
      const authErr = requireApiKey(req, url);
      if (authErr) {
        return new Response(renderLoginHtml(), {
          status: 401,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
      const keyFromQuery = url.searchParams.get('key');
      const extraHeaders = {};
      if (keyFromQuery && apiKey && keyFromQuery === apiKey) {
        extraHeaders['Set-Cookie'] = `co_relay_key=${encodeURIComponent(keyFromQuery)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`;
      }
      return new Response(renderCloudShellHtml(), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders }
      });
    }

    return jsonResp(404, { ok: false, message: 'Not found' });
  }

  return { handleRequest, machines, tickets, commands };
}

function renderLoginHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Co_Agents Cloud Relay</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#F8FAFC;color:#0F172A;display:grid;place-items:center;height:100vh;margin:0}
form{background:#fff;border:1px solid #E2E8F0;border-radius:14px;padding:24px;width:min(360px,90vw);box-shadow:0 6px 24px rgba(15,23,42,.06)}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #CBD5E1;border-radius:8px;margin:12px 0}
button{width:100%;padding:10px;border:0;border-radius:8px;background:#2563EB;color:#fff;font-weight:600;cursor:pointer}</style></head>
<body><form method="GET" action="/"><h3>Co_Agents E2EE Cloud Relay</h3><p style="font-size:13px;color:#475569">Enter your Relay API Key to open the remote War Room.</p>
<input type="password" name="key" placeholder="RELAY_API_KEY" required autofocus><button type="submit">Unlock Relay</button></form></body></html>`;
}

function renderCloudShellHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Co_Agents Remote War Room (E2EE Relay)</title>
  <link rel="stylesheet" href="/style.css" />
  <style>
    .ca-relay-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;background:#0F172A;color:#F8FAFC;font-size:12px}
    .ca-relay-actions{display:flex;gap:8px;align-items:center}
    .ca-relay-btn{background:#1E293B;color:#E2E8F0;border:1px solid #334155;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer}
    .ca-relay-btn:hover{background:#334155}
  </style>
</head>
<body>
  <div class="ca-relay-bar">
    <span id="ca-relay-status">Connecting to paired machine…</span>
    <div class="ca-relay-actions">
      <button class="ca-relay-btn" id="ca-btn-ticket">+ Pair Ticket</button>
      <button class="ca-relay-btn" id="ca-btn-e2ee">🔐 E2EE Key</button>
    </div>
  </div>
  <main id="app"></main>
  <script>
  (function() {
    window.__COAGENTS_CLOUD_BRIDGE__ = true;
    const origFetch = window.fetch.bind(window);
    let currentSnap = null;
    let currentMachineId = '';

    const enc = new TextEncoder();
    const HKDF_SALT = enc.encode('co-agents-e2ee-v1-salt');
    const HKDF_INFO = enc.encode('co-agents-e2ee-v1-aes256gcm');
    const AAD = enc.encode('co-agents-e2ee-v1');

    function b64ToBytes(s) {
      const bin = atob(String(s || ''));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    function bytesToB64(bytes) {
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    async function deriveAesKey(rawKeyStr) {
      const ikm = enc.encode(rawKeyStr.trim());
      const baseKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: HKDF_INFO },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    }
    async function maybeDecrypt(obj) {
      if (!obj || obj.__e2ee !== 'v1') return obj;
      const keyStr = localStorage.getItem('co_agents_e2ee_key') || '';
      if (!keyStr) throw new Error('E2EE_KEY_REQUIRED');
      const aesKey = await deriveAesKey(keyStr);
      const iv = b64ToBytes(obj.iv);
      const ct = b64ToBytes(obj.ct);
      const tag = b64ToBytes(obj.tag);
      const combined = new Uint8Array(ct.length + tag.length);
      combined.set(ct, 0);
      combined.set(tag, ct.length);
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: AAD }, aesKey, combined);
      return JSON.parse(new TextDecoder().decode(plainBuf));
    }
    async function maybeEncrypt(obj) {
      const keyStr = localStorage.getItem('co_agents_e2ee_key') || '';
      if (!keyStr || obj == null) return obj;
      const aesKey = await deriveAesKey(keyStr);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encoded = enc.encode(JSON.stringify(obj));
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, aesKey, encoded));
      const ct = encrypted.slice(0, encrypted.length - 16);
      const tag = encrypted.slice(encrypted.length - 16);
      return { __e2ee: 'v1', iv: bytesToB64(iv), tag: bytesToB64(tag), ct: bytesToB64(ct) };
    }

    async function pullSnapshot() {
      const res = await origFetch('/api/relay/snapshot' + (currentMachineId ? '?machineId=' + encodeURIComponent(currentMachineId) : ''));
      const data = await res.json();
      const el = document.getElementById('ca-relay-status');
      if (!res.ok || !data.ok) {
        if (el) el.textContent = 'No machine paired yet — click "+ Pair Ticket" to link your Mac/Linux host.';
        return null;
      }
      currentMachineId = data.machineId;
      try {
        currentSnap = await maybeDecrypt(data.snapshot);
        if (el) el.textContent = (data.online ? '🟢 ' : '⚪ ') + data.machineName + (data.snapshot?.__e2ee === 'v1' ? ' · 🔐 E2EE Verified' : ' · Connected');
      } catch (e) {
        if (el) el.textContent = '🔐 Encrypted snapshot received — click "E2EE Key" to unlock.';
      }
      return currentSnap;
    }

    document.getElementById('ca-btn-ticket').onclick = async () => {
      const r = await origFetch('/api/relay/ticket', { method: 'POST' }).then(x => x.json());
      if (r.ticket) prompt('Copy this 1-time Pairing Ticket and run:\\n./scripts/pair-cloud.sh ' + location.origin + ' ' + r.ticket + ' <RELAY_API_KEY> --e2ee', r.ticket);
    };
    document.getElementById('ca-btn-e2ee').onclick = () => {
      const cur = localStorage.getItem('co_agents_e2ee_key') || '';
      const next = prompt('Paste your local E2EE key (stored only in this browser localStorage):', cur);
      if (next !== null) {
        if (next.trim()) localStorage.setItem('co_agents_e2ee_key', next.trim());
        else localStorage.removeItem('co_agents_e2ee_key');
        location.reload();
      }
    };

    window.fetch = async function(input, init) {
      const u = typeof input === 'string' ? input : input.url;
      if (u.startsWith('/api/') && !u.startsWith('/api/relay/')) {
        if ((!init || !init.method || init.method === 'GET') && u.startsWith('/api/bootstrap')) {
          const snap = await pullSnapshot();
          if (snap) return new Response(JSON.stringify(snap), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        const method = (init && init.method) || 'GET';
        const rawBody = init && init.body ? JSON.parse(init.body) : null;
        const wireBody = rawBody ? await maybeEncrypt(rawBody) : null;
        const cmdRes = await origFetch('/api/relay/command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ machineId: currentMachineId, method, path: u, body: wireBody })
        }).then(r => r.json());
        const plainRes = await maybeDecrypt(cmdRes.result || {});
        return new Response(JSON.stringify(plainRes), { status: cmdRes.ok ? 200 : (plainRes?.httpStatus || 502), headers: { 'Content-Type': 'application/json' } });
      }
      return origFetch(input, init);
    };
  })();
  </script>
  <script src="/office-app.js"></script>
</body>
</html>`;
}
