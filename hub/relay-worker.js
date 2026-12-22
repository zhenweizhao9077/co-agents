#!/usr/bin/env node
'use strict';

/**
 * Co_Agents Mac Cloud Relay Worker (24h daemon via com.coagents.cloud-relay.plist)
 * - Uses persistent long-polling (18s server hold, 0ms instant wakeup when mobile sends a command)
 * - Pushes compact metadata snapshots immediately when local Hub SSE emits an update
 * - Proxies cloud commands directly to local Co_Agents Hub (http://127.0.0.1:3210)
 * - Zero extra LLM tokens, zero public ports exposed on Mac
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const e2ee = require('./e2ee');

const { getDataDir } = require('./store');

const HUB_BASE = process.env.CO_AGENTS_HUB_BASE
  || `http://127.0.0.1:${process.env.CO_AGENTS_PORT || 3210}`;
const CONFIG_PATH = path.join(getDataDir(), 'relay-config.json');
const HUB_STATE_PATH = path.join(getDataDir(), 'state.json');

function readHubPairToken() {
  try {
    if (fs.existsSync(HUB_STATE_PATH)) {
      const s = JSON.parse(fs.readFileSync(HUB_STATE_PATH, 'utf8'));
      return String(s?.pairToken || '').trim();
    }
  } catch {}
  return '';
}

function loadRelayConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function saveRelayConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

async function apiPost(cfg, endpoint, body, includeMachineSecret = true) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.apiKey}`,
    'x-api-key': cfg.apiKey
  };
  if (includeMachineSecret && cfg.machineSecret) {
    headers['x-coagents-machine-secret'] = cfg.machineSecret;
  }
  const res = await fetch(`${cfg.cloudBaseUrl}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(endpoint.endsWith('/result') ? 8000 : 30000)
  });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) {
    throw Object.assign(new Error(`HTTP ${res.status}: ${json.message || text.slice(0, 200)}`), { status: res.status });
  }
  return json;
}

async function fetchBootstrapData() {
  const pairToken = readHubPairToken();
  const res = await fetch(`${HUB_BASE}/api/bootstrap`, {
    headers: pairToken ? { Authorization: `Bearer ${pairToken}` } : {},
    signal: AbortSignal.timeout(5000)
  });
  if (!res.ok) throw new Error(`Local Hub HTTP ${res.status}`);
  return res.json();
}

function selectCompactThreads(allThreads = [], needsYou = []) {
  const required = new Set(needsYou.flatMap(item => [item.threadId, item.childThreadId]).filter(Boolean));
  const pinned = allThreads.filter(t => required.has(t.id));
  const remaining = Math.max(0, 40 - pinned.length);
  const collabs = allThreads.filter(t => t.type === 'collab' && !required.has(t.id)).slice(0, Math.min(25, remaining));
  const others = allThreads.filter(t => t.type !== 'collab' && !required.has(t.id)).slice(0, remaining - collabs.length);
  return [...pinned, ...collabs, ...others]
    .sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime())
    .map(t => {
      // Strip heavy message arrays from periodic snapshot to stay well under 320KB relay limit
      const copy = { ...t };
      if (Array.isArray(copy.messages) && copy.messages.length > 1) {
        copy.messages = [copy.messages[0]];
      }
      if (Array.isArray(copy.steps)) {
        copy.steps = copy.steps.map(s => {
          const sc = { ...s };
          if (sc.resultText && sc.resultText.length > 360) sc.resultText = sc.resultText.slice(0, 360);
          if (sc.prompt && sc.prompt.length > 360) sc.prompt = sc.prompt.slice(0, 360);
          return sc;
        });
      }
      return copy;
    });
}

async function buildLegacySnapshot(preloaded = null) {
  const data = preloaded || await fetchBootstrapData();
  return {
    defaultWorkspace: data.defaultWorkspace,
    agents: data.agents || [],
    threads: selectCompactThreads(data.threads || [], data.needsYou || [])
  };
}

async function buildRichSnapshot(preloaded = null) {
  const data = preloaded || await fetchBootstrapData();
  const base = await buildLegacySnapshot(data);
  return {
    ...base,
    warRoom: data.warRoom || null,
    approvalLevels: data.approvalLevels || [],
    projects: (data.projects || []).slice(0, 25),
    squads: data.squads || [],
    needsYou: data.needsYou || [],
    quota: (data.quota || []).slice(0, 12),
    tokenEconomy: data.tokenEconomy || null,
    bots: (data.bots || []).slice(0, 15),
    hibernation: data.hibernation || null,
    e2ee: data.e2ee || null,
    lark: data.lark ? { enabled: Boolean(data.lark.enabled) } : null,
    network: data.network
      ? { localUrl: data.network.localUrl, port: data.network.port } // Strip ?token= pairToken before cloud upload!
      : undefined
  };
}

// The envelope adds base64 overhead. Drop history before dropping any pending
// request. Never truncate option IDs, answers or security warnings.
function fitSnapshot(snapshot, encrypted, live = false) {
  const limit = live ? (encrypted ? 670000 : 890000) : (encrypted ? 239000 : 319000);
  const fits = () => Buffer.byteLength(JSON.stringify(snapshot)) <= limit;
  if (fits()) return snapshot;
  const needed = new Set(snapshot.needsYou.flatMap(n => [n.threadId, n.childThreadId]));
  snapshot.threads = snapshot.threads.map(t => {
    const { messages, orchestrationHistory, liveProgress, steps, ...rest } = t;
    return { ...rest, steps: steps?.map(s => ({
      id: s.id, state: s.state, title: s.title, label: s.label, agentId: s.agentId,
      decisionGate: s.decisionGate?.status === 'pending' ? s.decisionGate : undefined
    })) };
  });
  if (!fits()) {
    // Preserve the lobby even if one huge thread exceeded the whole budget.
    snapshot.threads = snapshot.threads.map(t => {
      if (needed.has(t.id)) return t;
      const { id, type, title, status, agentIds, updatedAt, dir, steps } = t;
      return { id, type, title, status, agentIds, updatedAt, dir, steps };
    });
  }
  if (!fits()) {
    snapshot.tokenEconomy = null;
    snapshot.bots = [];
    snapshot.quota = [];
    snapshot.threads = snapshot.threads.map(({ id, type, title, status, agentIds, updatedAt, steps }) =>
      ({ id, type, title: title?.slice(0, 180), status, agentIds, updatedAt,
        steps: steps?.map(({ id, state, agentId }) => ({ id, state, agentId })) }));
  }
  if (fits()) return snapshot;
  if (live) throw relayError(413, '待处理数据超出中继上限，请在本机工作台核对');
  // Too many pending details for a heartbeat. An index without warRoom
  // makes the workbench request the larger live bootstrap before displaying
  // choices. Never offer a partial/cut-off approval as a real decision.
  snapshot.warRoom = null;
  snapshot.needsYou = snapshot.needsYou.map(({ id, threadId, stepId, childThreadId }) =>
    ({ id, threadId, stepId, childThreadId }));
  if (fits()) return snapshot;
  return { agents: [], threads: [], needsYou: [], warRoom: null };
}

let lastSnapshotHash = '';
async function sendHeartbeat(cfg, force) {
  try {
    const rawData = await fetchBootstrapData();
    const rich = fitSnapshot(await buildRichSnapshot(rawData), Boolean(cfg.e2eeKey));
    const h = crypto.createHash('sha1').update(JSON.stringify(rich)).digest('hex');
    if (!force && h === lastSnapshotHash) return;

    const sendSnap = async (snapObj, ver) => {
      const wire = cfg.e2eeKey ? e2ee.encryptEnvelope(snapObj, cfg.e2eeKey) : snapObj;
      await apiPost(cfg, '/openapi/relay/machine/heartbeat', {
        machineId: cfg.machineId,
        version: cfg.e2eeKey ? `${ver}-e2ee` : ver,
        snapshot: wire
      });
    };

    try {
      await sendSnap(rich, '2.2.0');
    } catch (richErr) {
      // Graceful fallback if cloud endpoint hasn't finished rolling out v2.2 schema yet
      if (!cfg.e2eeKey && /HTTP 400/.test(String(richErr.message || ''))) {
        const legacy = await buildLegacySnapshot(rich);
        await sendSnap(legacy, '2.1.0');
      } else {
        throw richErr;
      }
    }
    lastSnapshotHash = h;
  } catch (err) {
    console.error('[Relay] heartbeat error:', err.message);
  }
}

// A slow, pre-approval heartbeat must never overtake the post-approval one.
let sending = null;
let queued = false;
let forceNext = false;
function pushHeartbeat(cfg, force = false) {
  queued = true;
  forceNext ||= force;
  if (!sending) {
    sending = (async () => {
      try {
        while (queued) {
          const mustSend = forceNext;
          queued = forceNext = false;
          await sendHeartbeat(cfg, mustSend);
        }
      } finally {
        sending = null;
      }
    })();
  }
  return sending;
}

function relayError(status, message) {
  return Object.assign(new Error(message), { status });
}

function checkLease(cmd, cfg, clockOffsetMs = 0) {
  if (cmd.machineId !== cfg.machineId || !cmd.id || !/^[a-f0-9]{64}$/.test(cmd.leaseToken)) {
    throw relayError(403, '中继指令与本机或租约不匹配');
  }
  const now = Date.now() + (Number.isFinite(clockOffsetMs) ? clockOffsetMs : 0);
  if (!(cmd.leaseExpiresAt > now) || !(cmd.expiresAt > now)) {
    throw relayError(410, '指令已过期，未执行，请刷新后重试');
  }
}

// Bind the choice to the exact gate as well as the step. Several gates may
// open in succession on the same step while an older phone view is still open.
const gateLocks = new Set();
async function executeLocalCommand(cmd, cfg, pairToken = readHubPairToken(), clockOffsetMs = 0) {
  checkLease(cmd, cfg, clockOffsetMs);
  if (!['GET', 'POST'].includes(cmd.method) || typeof cmd.path !== 'string' ||
      !cmd.path.startsWith('/api/') || /[\\#\s]/.test(cmd.path) ||
      new URL(cmd.path, HUB_BASE).pathname !== cmd.path.split('?')[0]) {
    throw relayError(400, '无效的中继请求');
  }
  const isQaPath = cmd.path.startsWith('/api/dashboard-qa/');
  const url = (isQaPath ? QA_BASE : HUB_BASE) + cmd.path;
  const pathname = cmd.path.split('?')[0];
  const privileged = /^\/api\/threads\/[^/?]+\/(respond|control)$/.test(pathname);
  if (privileged && (cmd.path !== pathname || cmd.method !== 'POST')) {
    throw relayError(400, '审批指令必须使用 POST 且不带查询参数');
  }
  const opts = {
    method: cmd.method,
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(pairToken ? { Authorization: `Bearer ${pairToken}` } : {})
    },
    signal: AbortSignal.timeout(25000)
  };
  let body = cmd.body;
  if (cmd.method === 'POST') {
    if (e2ee.isEnvelope(body)) {
      if (!cfg.e2eeKey) throw relayError(403, '收到加密命令，但本机尚未配置 E2EE 密钥');
      try { body = e2ee.decryptEnvelope(body, cfg.e2eeKey); }
      catch { throw relayError(403, 'E2EE 密钥不匹配，未执行指令'); }
    } else if (cfg.e2eeKey && privileged) {
      throw relayError(403, '本机已启用 E2EE，请先配置密钥再提交审批');
    }
    if (privileged) {
      if (!pairToken) throw relayError(403, '本机未取得 Hub 配对凭据，未执行审批');
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.hasOwn(body, '_childThreadIds')) {
        throw relayError(400, '审批指令格式无效');
      }
      if (cmd.path.endsWith('/respond') && !(typeof body.requestId === 'string' && body.requestId.trim())) {
        throw relayError(400, '审批缺少请求 ID，请刷新后重试');
      }
      if (cmd.path.endsWith('/control') && (typeof body.action !== 'string' || !body.action || body.action !== body.action.trim())) {
        throw relayError(400, '控制操作无效');
      }
    }
    opts.body = JSON.stringify(body || {});
  }

  const gate = privileged && cmd.method === 'POST' && body?.action === 'resolve_gate' && cmd.path.endsWith('/control');
  const lock = gate && JSON.stringify([cmd.path, body.stepId]);
  if (gate) {
    if (![body.gateId, body.stepId, body.decision].every(x => typeof x === 'string' && x.trim())
        || body.gateId !== body.gateId.trim() || body.stepId !== body.stepId.trim()
        || (body.note !== undefined && typeof body.note !== 'string')) {
      throw relayError(400, '门禁缺少决策或标识，请刷新后重试');
    }
    if (gateLocks.has(lock)) throw relayError(409, '此步骤的决策正在提交，请刷新确认');
    gateLocks.add(lock);
  }
  try {
    if (gate) {
      const detail = await fetch(url.slice(0, -'/control'.length), {
        method: 'GET', headers: opts.headers, signal: opts.signal, redirect: 'error'
      });
      if (!detail.ok) throw relayError(detail.status, '无法核对当前决策门禁');
      const step = (await detail.json()).steps?.find(s => s.id === body.stepId);
      const current = step?.decisionGate;
      if (current?.gateId === body.gateId && current.status === 'resolved' &&
          current.decision === body.decision.trim() && (current.note || '') === (body.note || '').trim()) {
        return { ok: true, alreadyResolved: true, stepId: body.stepId, gateId: body.gateId };
      }
      if (step?.state !== 'blocked' || current?.status !== 'pending' || current.gateId !== body.gateId) {
        throw relayError(409, '门禁已处理或已变更，请刷新后查看');
      }
      checkLease(cmd, cfg, clockOffsetMs);
    }
    let res;
    try {
      res = await fetch(url, opts);
    } catch (err) {
      if (!isQaPath) throw err;
      res = await fetch(HUB_BASE + cmd.path, opts);
    }
    const text = await res.text();
    let result;
    try { result = JSON.parse(text); } catch { result = { raw: text }; }
    if (!res.ok || result?.ok === false) {
      const errStatus = Number.isInteger(result?.statusCode) && result.statusCode >= 400 && result.statusCode <= 599
        ? result.statusCode
        : (result?.conflict ? 409 : (res.ok ? 400 : res.status));
      throw relayError(errStatus, result?.error || `Local Hub HTTP ${res.status}`);
    }
    if (privileged && result?.ok !== true) throw new Error('本机审批回执格式无效，请刷新确认');
    if (gate && result?.gateId && result.gateId !== body.gateId) {
      throw relayError(409, '返回门禁标识与请求不匹配，请刷新核对');
    }
    // The privileged Hub bootstrap includes a pairing URL. It must never be
    // sent to the cloud, including on the live read after a mutation.
    if (pathname === '/api/bootstrap') {
      return fitSnapshot(await buildRichSnapshot(result), Boolean(cfg.e2eeKey), true);
    }
    return result;
  } finally {
    if (gate) gateLocks.delete(lock);
  }
}

async function consumeCommand(cfg, cmd, { execute = executeLocalCommand, post = apiPost, refresh = pushHeartbeat, clockOffsetMs = 0 } = {}) {
  const receipt = { machineId: cfg.machineId, commandId: cmd.id, leaseToken: cmd.leaseToken };
  const encode = data => cfg.e2eeKey ? e2ee.encryptEnvelope(data, cfg.e2eeKey) : data;
  try {
    const result = await execute(cmd, cfg, undefined, clockOffsetMs);
    receipt.result = encode(result && typeof result === 'object' && !Array.isArray(result) ? result : { data: result });
    receipt.status = 'succeeded';
  } catch (err) {
    const uncertain = !err.status && cmd.method === 'POST';
    receipt.status = uncertain ? 'indeterminate' : 'failed';
    const error = uncertain ? '本机回执未确认，请先刷新核对处理结果' : String(err.message || err).slice(0, 1000);
    receipt.result = encode({ httpStatus: err.status || (uncertain ? 504 : 502), error });
    receipt.error = cfg.e2eeKey ? '请解密查看本机处理结果' : error;
  }
  if (cmd.method === 'POST' && receipt.status === 'succeeded' && !String(cmd.path || '').startsWith('/api/uploads/')) {
    void refresh(cfg, true);
  }

  // Losing the response to a successful result upload must not turn a write
  // into a failure or execute it again. Replay the identical wire envelope.
  for (let attempt = 0; ; attempt++) {
    try {
      return await post(cfg, '/openapi/relay/machine/result', receipt);
    } catch (err) {
      if (attempt >= 2 || (err.status >= 400 && err.status < 500 && err.status !== 429)) throw err;
      await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
}

const inFlight = new Map();
function handleCommand(cfg, cmd, dependencies) {
  const key = JSON.stringify([cfg.machineId, cmd.id]);
  if (inFlight.has(key)) return inFlight.get(key);
  const work = Promise.resolve().then(() => consumeCommand(cfg, cmd, dependencies)).finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

async function pairCli(ticket, apiKey, cloudBaseUrl) {
  const machineSecret = crypto.randomBytes(32).toString('hex');
  const machineName = os.hostname().replace(/\.local$/, '');
  const tmpCfg = { cloudBaseUrl, apiKey };
  const res = await apiPost(tmpCfg, '/openapi/relay/machine/pair', {
    ticket,
    machineName,
    machineSecret
  }, false);
  const finalCfg = {
    cloudBaseUrl,
    apiKey,
    machineId: res.machineId,
    machineName: res.machineName || machineName,
    machineSecret,
    pairedAt: res.pairedAt || Date.now()
  };
  saveRelayConfig(finalCfg);
  console.log('[Relay] Paired successfully! machineId:', finalCfg.machineId);
}

async function watchLocalSse(cfg) {
  let debounce = null;
  while (true) {
    try {
      const res = await fetch(`${HUB_BASE}/api/events`);
      if (!res.ok || !res.body) throw new Error('SSE unavailable');
      const reader = res.body.getReader();
      while (true) {
        const { done } = await reader.read();
        if (done) break;
        clearTimeout(debounce);
        debounce = setTimeout(() => void pushHeartbeat(cfg, false), 300);
      }
    } catch {
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}

async function pollLoop(cfg) {
  console.log(`[Relay] Long-polling ${cfg.cloudBaseUrl} as ${cfg.machineName} (${cfg.machineId})`);
  while (true) {
    try {
      // A slow GET or receipt retry should not block the next phone approval.
      // Bound local concurrency while continuing to long-poll for new work.
      if (inFlight.size >= 10) {
        await Promise.race(inFlight.values()).catch(() => {});
        continue;
      }
      const data = await apiPost(cfg, '/openapi/relay/machine/poll', {
        machineId: cfg.machineId,
        maxCommands: Math.min(5, 10 - inFlight.size)
      });
      const clockOffsetMs = Number.isFinite(data?.serverTime) ? (data.serverTime - Date.now()) : 0;
      const cmds = Array.isArray(data.commands) ? data.commands : [];
      for (const cmd of cmds) {
        void handleCommand(cfg, cmd, { clockOffsetMs }).catch(err => console.error('[Relay] receipt error:', err.message));
      }
    } catch (err) {
      console.error('[Relay] poll error:', err.message);
      await new Promise(r => setTimeout(r, 2500));
    }
  }
}

async function main() {
  if (process.argv[2] === '--e2ee-init') {
    const cfg = loadRelayConfig() || {};
    const key = process.argv[3] || e2ee.generateKey();
    cfg.e2eeKey = key;
    saveRelayConfig(cfg);
    console.log('[Relay] E2EE v1 enabled! fingerprint:', e2ee.keyFingerprint(key));
    console.log('[Relay] Paste this E2EE key into your cloud/mobile client (never sent to relay server):');
    console.log(key);
    return;
  }

  if (process.argv[2] === '--e2ee-disable') {
    const cfg = loadRelayConfig();
    if (cfg && cfg.e2eeKey) {
      delete cfg.e2eeKey;
      saveRelayConfig(cfg);
    }
    console.log('[Relay] E2EE disabled (reverted to plaintext compatibility mode).');
    return;
  }

  if (process.argv[2] === '--pair') {
    const ticket = process.argv[3];
    const apiKey = process.argv[4];
    const cloudBaseUrl = String(process.argv[5] || '').replace(/\/+$/, '');
    if (!ticket || !apiKey || !cloudBaseUrl) {
      console.error('Usage: node relay-worker.js --pair <ticket> <apiKey> <cloudBaseUrl>');
      process.exit(1);
    }
    await pairCli(ticket, apiKey, cloudBaseUrl);
    return;
  }

  const cfg = loadRelayConfig();
  if (!cfg || !cfg.machineId || !cfg.machineSecret || !cfg.apiKey) {
    console.log('[Relay] Waiting for pairing config at', CONFIG_PATH);
    setInterval(() => {
      if (loadRelayConfig()?.machineId) process.exit(0);
    }, 5000);
    return;
  }

  await pushHeartbeat(cfg, true);
  setInterval(() => void pushHeartbeat(cfg, false), 4000);
  setInterval(() => void pushHeartbeat(cfg, true), 20000);
  void watchLocalSse(cfg);
  await pollLoop(cfg);
}

module.exports = { buildRichSnapshot, fitSnapshot, selectCompactThreads, executeLocalCommand, handleCommand };

if (require.main === module) main().catch(err => {
  console.error('[Relay] fatal:', err);
  process.exit(1);
});
