'use strict';

/**
 * Co_Agents Chunked Attachment Upload Manager
 * Receives base64 chunks over local HTTP or Cloud Relay, writes safely to hub/data/uploads/,
 * and validates attachment paths before delivering them natively to Agents.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPLOADS_DIR = path.join(__dirname, 'data', 'uploads');
const MAX_FILE_BYTES = 35 * 1024 * 1024; // 35 MB per attachment
const DEFAULT_CHUNK_BYTES = 180 * 1024;  // 180 KB raw (~240 KB base64) — safe for all cloud gateways

const activeUploads = new Map(); // uploadId -> { id, safeName, origName, mimeType, expectedSize, tmpPath, finalPath, receivedBytes, createdAt }

function ensureDir() {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function sanitizeName(name) {
  const base = path.basename(String(name || 'attachment')).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  return (base || 'attachment').slice(0, 100);
}

function detectKind(mimeType, name) {
  const m = String(mimeType || '').toLowerCase();
  const ext = path.extname(String(name || '')).toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|svg)$/.test(ext)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv|avi)$/.test(ext)) return 'video';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac|flac)$/.test(ext)) return 'audio';
  return 'file';
}

function formatSize(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function initUpload({ name, mimeType, size }) {
  ensureDir();
  const expectedSize = Number(size || 0);
  if (expectedSize > MAX_FILE_BYTES) {
    return { ok: false, error: `单个附件不能超过 ${Math.floor(MAX_FILE_BYTES / (1024 * 1024))} MB` };
  }
  const uploadId = `up_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const origName = String(name || 'attachment').slice(0, 120);
  const safeName = `${uploadId}_${sanitizeName(origName)}`;
  const tmpPath = path.join(UPLOADS_DIR, `${safeName}.part`);
  const finalPath = path.join(UPLOADS_DIR, safeName);
  fs.writeFileSync(tmpPath, Buffer.alloc(0));
  activeUploads.set(uploadId, {
    id: uploadId,
    origName,
    safeName,
    mimeType: String(mimeType || 'application/octet-stream'),
    expectedSize,
    tmpPath,
    finalPath,
    receivedBytes: 0,
    createdAt: Date.now()
  });
  return { ok: true, uploadId, chunkSize: DEFAULT_CHUNK_BYTES };
}

function appendChunk({ uploadId, data }) {
  const rec = activeUploads.get(uploadId);
  if (!rec) return { ok: false, error: '上传会话不存在或已过期，请重试' };
  if (typeof data !== 'string' || !data) return { ok: false, error: '分片数据为空' };
  const buf = Buffer.from(data, 'base64');
  if (rec.receivedBytes + buf.length > MAX_FILE_BYTES) {
    try { fs.unlinkSync(rec.tmpPath); } catch {}
    activeUploads.delete(uploadId);
    return { ok: false, error: '附件超过最大体积限制' };
  }
  fs.appendFileSync(rec.tmpPath, buf);
  rec.receivedBytes += buf.length;
  return { ok: true, uploadId, receivedBytes: rec.receivedBytes };
}

function finishUpload({ uploadId }) {
  const rec = activeUploads.get(uploadId);
  if (!rec) return { ok: false, error: '上传会话不存在或已完成' };
  activeUploads.delete(uploadId);
  fs.renameSync(rec.tmpPath, rec.finalPath);
  const kind = detectKind(rec.mimeType, rec.origName);
  return {
    ok: true,
    attachment: {
      id: rec.id,
      name: rec.origName,
      mimeType: rec.mimeType,
      size: rec.receivedBytes,
      kind,
      path: rec.finalPath
    }
  };
}

function resolveAttachments(rawList) {
  if (!Array.isArray(rawList) || !rawList.length) return [];
  ensureDir();
  const rootReal = fs.realpathSync(UPLOADS_DIR);
  const resolved = [];
  for (const item of rawList.slice(0, 10)) {
    if (!item || typeof item !== 'object' || !item.path) continue;
    try {
      const target = path.resolve(String(item.path));
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) continue;
      const real = fs.realpathSync(target);
      if (!real.startsWith(rootReal + path.sep)) continue;
      const st = fs.statSync(real);
      const name = String(item.name || path.basename(real));
      const mimeType = String(item.mimeType || 'application/octet-stream');
      resolved.push({
        id: String(item.id || path.basename(real)),
        name,
        mimeType,
        size: st.size,
        kind: item.kind || detectKind(mimeType, name),
        path: real
      });
    } catch {}
  }
  return resolved;
}

function formatAttachmentsPrompt(text, attachments) {
  const base = String(text || '').trim();
  if (!attachments || !attachments.length) return base;
  const lines = attachments.map(a => {
    const tag = a.kind === 'image' ? '图片' : a.kind === 'video' ? '视频' : a.kind === 'audio' ? '音频' : '附件';
    return `- [${tag}] ${a.name} (${a.mimeType}, ${formatSize(a.size)}): ${a.path}`;
  });
  const header = base || '请查看并分析我发送的以下附件：';
  return `${header}\n\n[用户随消息上传的本地附件]\n${lines.join('\n')}\n（以上文件已保存在本机磁盘，可直接读取或分析）`;
}

module.exports = {
  UPLOADS_DIR,
  initUpload,
  appendChunk,
  finishUpload,
  resolveAttachments,
  formatAttachmentsPrompt,
  formatSize
};
