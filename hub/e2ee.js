'use strict';

/**
 * Co_Agents Zero-Dependency End-to-End Encryption (E2EE v1)
 * Adapted from stablyai/orca blind-forwarder relay security architecture:
 * - Uses Node built-in `crypto` (HKDF-SHA256 + AES-256-GCM) with identical WebCrypto wire format
 * - Cloud relay only sees opaque `{ __e2ee: 'v1', iv, tag, ct }` envelopes, never plaintext prompts/diffs/snapshots
 * - 100% backward-compatible: active only when an `e2eeKey` is configured in relay-config.json
 */

const crypto = require('crypto');

const E2EE_VERSION = 'v1';
const HKDF_SALT = Buffer.from('co-agents-e2ee-v1-salt', 'utf8');
const HKDF_INFO = Buffer.from('co-agents-e2ee-v1-aes256gcm', 'utf8');
const AAD = Buffer.from('co-agents-e2ee-v1', 'utf8');

function generateKey() {
  return crypto.randomBytes(32).toString('base64url');
}

function keyFingerprint(secret) {
  return crypto.createHash('sha256').update(String(secret || ''), 'utf8').digest('hex').slice(0, 12);
}

function deriveAesKey(secret) {
  const ikm = Buffer.from(String(secret || ''), 'utf8');
  if (ikm.length < 16) {
    throw new Error('E2EE key must be at least 16 characters');
  }
  const derived = crypto.hkdfSync('sha256', ikm, HKDF_SALT, HKDF_INFO, 32);
  return Buffer.from(derived);
}

function isEnvelope(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    value.__e2ee === E2EE_VERSION &&
    typeof value.iv === 'string' &&
    typeof value.tag === 'string' &&
    typeof value.ct === 'string'
  );
}

function encryptEnvelope(payload, secret) {
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    __e2ee: E2EE_VERSION,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64')
  };
}

function decryptEnvelope(envelope, secret) {
  if (!isEnvelope(envelope)) {
    throw new Error('Invalid E2EE envelope');
  }
  const key = deriveAesKey(secret);
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ct = Buffer.from(envelope.ct, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  const out = Buffer.concat([decipher.update(ct), decipher.final()]);
  return JSON.parse(out.toString('utf8'));
}

module.exports = {
  E2EE_VERSION,
  generateKey,
  keyFingerprint,
  isEnvelope,
  encryptEnvelope,
  decryptEnvelope
};
