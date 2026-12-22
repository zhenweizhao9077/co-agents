'use strict';

/**
 * Co_Agents Zero-Dependency Native Web Push Engine (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)
 * --------------------------------------------------------------------------------------------
 * Enables lock-screen push notifications on iOS 16.4+ Home Screen PWAs, Android Chrome, and
 * desktop browsers without installing any third-party npm packages or IM bots.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getDataDir } = require('./store');

function b64urlEncode(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function b64urlDecode(str) {
  const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  return Buffer.from(norm + pad, 'base64');
}

function hkdfSha256(salt, ikm, info, length) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length));
}

function getVapidPath() {
  return path.join(getDataDir(), 'vapid.json');
}

function getSubsPath() {
  return path.join(getDataDir(), 'push-subscriptions.json');
}

function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const uncompressedPub = Buffer.concat([
    Buffer.from([0x04]),
    b64urlDecode(pubJwk.x),
    b64urlDecode(pubJwk.y)
  ]);
  return {
    publicKey: b64urlEncode(uncompressedPub),
    jwk: privJwk,
    createdAt: new Date().toISOString()
  };
}

function ensureVapidKeys() {
  const p = getVapidPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (fs.existsSync(p)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed?.publicKey && parsed?.jwk?.d) return parsed;
    } catch {}
  }
  const generated = generateVapidKeys();
  fs.writeFileSync(p, JSON.stringify(generated, null, 2), { mode: 0o600 });
  return generated;
}

function loadSubscriptions() {
  const p = getSubsPath();
  if (!fs.existsSync(p)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSubscriptions(subs) {
  const p = getSubsPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(subs, null, 2), { mode: 0o600 });
}

function buildVapidAuthHeader(endpoint, subject = 'mailto:admin@co-agents.local', vapid = null) {
  const keys = vapid || ensureVapidKeys();
  const url = new URL(endpoint);
  const aud = `${url.protocol}//${url.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = b64urlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64urlEncode(JSON.stringify({ aud, exp, sub: subject }));
  const signingInput = `${header}.${payload}`;
  const privKey = crypto.createPrivateKey({ key: keys.jwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privKey,
    dsaEncoding: 'ieee-p1363'
  });
  const jwt = `${signingInput}.${b64urlEncode(sig)}`;
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}

/**
 * Encrypts a UTF-8 JSON payload per RFC 8291 (`aes128gcm` Content-Encoding).
 */
function encryptAes128GcmPayload(payloadText, p256dhBase64Url, authBase64Url) {
  const uaPublic = b64urlDecode(p256dhBase64Url);
  const authSecret = b64urlDecode(authBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscriber p256dh public key (expected 65-byte uncompressed P-256 point)');
  }
  if (authSecret.length < 16) {
    throw new Error('Invalid subscriber auth secret (expected >= 16 bytes)');
  }

  const asEcdh = crypto.createECDH('prime256v1');
  const asPublic = asEcdh.generateKeys();
  const sharedSecret = asEcdh.computeSecret(uaPublic);
  const salt = crypto.randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = hkdfSha256(authSecret, sharedSecret, keyInfo, 32);
  const cek = hkdfSha256(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16);
  const nonce = hkdfSha256(salt, ikm, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12);

  const plainRecord = Buffer.concat([Buffer.from(String(payloadText || ''), 'utf8'), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plainRecord), cipher.final()]);
  const tag = cipher.getAuthTag();

  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(4096, 0);
  const idLenBuf = Buffer.from([asPublic.length]);

  return Buffer.concat([salt, rsBuf, idLenBuf, asPublic, ciphertext, tag]);
}

/**
 * Companion RFC 8291 decryptor for deterministic round-trip unit & E2E verification.
 */
function decryptAes128GcmPayload(bodyBuf, uaEcdh, authBase64Url) {
  const buf = Buffer.from(bodyBuf);
  const salt = buf.subarray(0, 16);
  const idLen = buf[20];
  const asPublic = buf.subarray(21, 21 + idLen);
  const encryptedAndTag = buf.subarray(21 + idLen);
  const ciphertext = encryptedAndTag.subarray(0, encryptedAndTag.length - 16);
  const tag = encryptedAndTag.subarray(encryptedAndTag.length - 16);

  const uaPublic = uaEcdh.getPublicKey();
  const authSecret = b64urlDecode(authBase64Url);
  const sharedSecret = uaEcdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = hkdfSha256(authSecret, sharedSecret, keyInfo, 32);
  const cek = hkdfSha256(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16);
  const nonce = hkdfSha256(salt, ikm, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12);

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const plainRecord = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  let end = plainRecord.length - 1;
  while (end >= 0 && plainRecord[end] === 0x00) end -= 1;
  if (end < 0 || plainRecord[end] !== 0x02) {
    throw new Error('Missing RFC 8291 record delimiter 0x02');
  }
  return plainRecord.subarray(0, end).toString('utf8');
}

function addSubscription(sub, meta = {}) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https?:\/\//i.test(sub.endpoint)) {
    throw new Error('Invalid push subscription endpoint');
  }
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (!p256dh || !auth) {
    throw new Error('Push subscription missing keys.p256dh or keys.auth');
  }
  const subs = loadSubscriptions().filter(x => x && x.endpoint !== sub.endpoint);
  subs.push({
    endpoint: sub.endpoint,
    keys: { p256dh, auth },
    userAgent: String(meta.userAgent || '').slice(0, 180),
    createdAt: new Date().toISOString()
  });
  saveSubscriptions(subs);
  return { ok: true, count: subs.length };
}

function removeSubscription(endpoint) {
  const before = loadSubscriptions();
  const after = before.filter(x => x && x.endpoint !== endpoint);
  saveSubscriptions(after);
  return { ok: true, removed: before.length - after.length, count: after.length };
}

async function sendNotificationToAll(payloadObj, { subject = 'mailto:admin@co-agents.local', fetchImpl = fetch } = {}) {
  const subs = loadSubscriptions();
  if (!subs.length) return { ok: true, sent: 0, expired: 0, failed: 0 };

  const vapid = ensureVapidKeys();
  const jsonText = JSON.stringify(payloadObj);
  let sent = 0;
  let expired = 0;
  let failed = 0;
  const staleEndpoints = new Set();

  await Promise.all(subs.map(async sub => {
    try {
      const body = encryptAes128GcmPayload(jsonText, sub.keys.p256dh, sub.keys.auth);
      const authHdr = buildVapidAuthHeader(sub.endpoint, subject, vapid);
      const res = await fetchImpl(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'Content-Length': String(body.length),
          'TTL': '86400',
          'Urgency': 'high',
          'Authorization': authHdr
        },
        body,
        signal: AbortSignal.timeout(8000)
      });
      if (res.status >= 200 && res.status < 300) {
        sent += 1;
      } else if (res.status === 404 || res.status === 410) {
        expired += 1;
        staleEndpoints.add(sub.endpoint);
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }));

  if (staleEndpoints.size) {
    saveSubscriptions(subs.filter(x => x && !staleEndpoints.has(x.endpoint)));
  }

  return { ok: true, sent, expired, failed };
}

function attachWebPushWatcher({ broker, getConfig, fetchImpl = fetch }) {
  const notifiedIds = new Set();

  const onBrokerChange = ev => {
    const cfg = typeof getConfig === 'function' ? getConfig() : {};
    if (cfg?.webPush?.enabled === false) return;
    const subject = cfg?.webPush?.subject || 'mailto:admin@co-agents.local';

    if (ev?.type === 'interaction_registered') {
      const item = ev.interaction || ev;
      const reqId = String(item.requestId || item.id || '').trim();
      if (!reqId || notifiedIds.has(reqId)) return;
      notifiedIds.add(reqId);
      if (notifiedIds.size > 400) {
        const first = notifiedIds.values().next().value;
        if (first) notifiedIds.delete(first);
      }
      const isQ = item.kind === 'question';
      sendNotificationToAll({
        title: isQ ? `❓ ${item.agentId || 'Agent'} Needs Clarification` : `🛡️ Approval Needed · ${item.agentId || 'Agent'}`,
        body: String(item.title || item.detail || 'Tap to review and respond in Co_Agents War Room').slice(0, 180),
        tag: `coagents-inter-${reqId}`,
        threadId: ev.threadId || item.threadId || '',
        interactionId: reqId,
        url: '/',
        requireInteraction: true,
        ts: Date.now()
      }, { subject, fetchImpl }).catch(() => {});
    }
  };

  if (broker && typeof broker.on === 'function') {
    broker.on('change', onBrokerChange);
  }
  return { detach: () => broker?.off?.('change', onBrokerChange) };
}

module.exports = {
  b64urlEncode,
  b64urlDecode,
  ensureVapidKeys,
  loadSubscriptions,
  addSubscription,
  removeSubscription,
  buildVapidAuthHeader,
  encryptAes128GcmPayload,
  decryptAes128GcmPayload,
  sendNotificationToAll,
  attachWebPushWatcher
};
