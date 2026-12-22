'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const uploads = require('../uploads');
const collab = require('../collab');

test('1. Chunked upload manager supports image/video/file upload, size guard, and prompt formatting', () => {
  const sampleBuf = Buffer.from('fake-png-binary-payload-1234567890-abcdef');
  const init = uploads.initUpload({
    name: '手机截图 01.png',
    mimeType: 'image/png',
    size: sampleBuf.length
  });
  assert.equal(init.ok, true);
  assert.ok(init.uploadId);

  const half = Math.ceil(sampleBuf.length / 2);
  const c1 = uploads.appendChunk({ uploadId: init.uploadId, data: sampleBuf.subarray(0, half).toString('base64') });
  const c2 = uploads.appendChunk({ uploadId: init.uploadId, data: sampleBuf.subarray(half).toString('base64') });
  assert.equal(c1.ok, true);
  assert.equal(c2.ok, true);
  assert.equal(c2.receivedBytes, sampleBuf.length);

  const fin = uploads.finishUpload({ uploadId: init.uploadId });
  assert.equal(fin.ok, true);
  assert.equal(fin.attachment.kind, 'image');
  assert.equal(fin.attachment.size, sampleBuf.length);
  assert.equal(fs.existsSync(fin.attachment.path), true);

  const resolved = uploads.resolveAttachments([fin.attachment]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].kind, 'image');

  const prompt = uploads.formatAttachmentsPrompt('', resolved);
  assert.match(prompt, /\[图片\]/);
  assert.ok(prompt.includes(resolved[0].path));

  // Cleanup test artifact from hub/data/uploads/
  try { fs.unlinkSync(fin.attachment.path); } catch {}

  // Oversize rejection (>35 MB)
  const over = uploads.initUpload({
    name: 'huge.mp4',
    mimeType: 'video/mp4',
    size: 40 * 1024 * 1024
  });
  assert.equal(over.ok, false);
});

test('2. Collab thread creation and follow-up message preserve attachment metadata', () => {
  const fakeConfig = {
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: 'AG', defaultModel: 'gemini' },
      { id: 'claude-code', name: 'Claude', sub: 'CC', defaultModel: 'doubao' }
    ]
  };
  const att = {
    id: 'up_test_1',
    name: 'demo.mp4',
    mimeType: 'video/mp4',
    size: 2048,
    kind: 'video',
    path: '/tmp/demo.mp4'
  };
  const thread = collab.createCollabThread({
    agentIds: ['antigravity', 'claude-code'],
    dir: '/tmp',
    prompt: '请分析这个录屏',
    attachments: [att]
  }, fakeConfig);
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.messages[0].attachments.length, 1);
  assert.equal(thread.messages[0].attachments[0].name, 'demo.mp4');

  const followupAtt = { ...att, id: 'up_test_2', name: 'spec.pdf', kind: 'file', mimeType: 'application/pdf' };
  collab.handleCollabMessage({
    thread,
    text: '补充一份说明文档',
    attachments: [followupAtt],
    config: fakeConfig,
    persistAndBroadcast: () => {}
  });
  const lastMe = [...thread.messages].reverse().find(m => m.from === 'me');
  assert.ok(lastMe);
  assert.equal(lastMe.attachments.length, 1);
  assert.equal(lastMe.attachments[0].name, 'spec.pdf');
});

test('3. Unified workbench frontend & cloud-app bundle include upload, directory picker, bots form, diff notes & mobile parity', () => {
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  const styleCss = fs.readFileSync(path.join(__dirname, '..', 'web', 'style.css'), 'utf8');
  const cloudCandidates = [
    path.join(__dirname, '..', '..', 'cloud-relay-worker', 'src', 'office-bundle.generated.ts'),
    path.join(__dirname, '..', '..', 'cloud-app', 'client', 'src', 'pages', 'workbench', 'office-bundle.generated.ts'),
    path.join(__dirname, '..', '..', 'cloud-app-template', 'client', 'src', 'pages', 'workbench', 'office-bundle.generated.ts')
  ];
  const cloudBundlePath = cloudCandidates.find(p => fs.existsSync(p));
  assert.ok(cloudBundlePath, 'cloud office-bundle.generated.ts must exist under cloud-relay-worker');
  const cloudBundle = fs.readFileSync(cloudBundlePath, 'utf8');

  for (const needle of [
    '/api/uploads/init',
    '/api/uploads/chunk',
    '/api/uploads/finish',
    '/api/fs/list',
    '/api/fs/mkdir',
    '/api/sync-desktop',
    'diff-note-toggle',
    'waiting-takeover',
    'lp.liveText || lp.text',
    'e.keyCode === 229',
    'shouldSubmitOnEnter',
    'enterkeyhint',
    'Enter 发送 · Shift+Enter 换行',
    'openInboxDialog',
    'detectCompletionTransitions',
    'RECENT_DONE_KEEP_MS',
    'inbox-open'
  ]) {
    assert.ok(appJs.includes(needle), `hub/web/app.js missing: ${needle}`);
    assert.ok(cloudBundle.includes(needle), `office-bundle.generated.ts out of sync, missing: ${needle}`);
  }

  assert.ok(styleCss.includes('.visually-hidden'), 'style.css missing accessible visually-hidden file input helper');
  assert.ok(styleCss.includes('font-size: max(16px, 1em)'), 'style.css missing iOS 16px zoom-prevention rule');
  assert.ok(!styleCss.includes('.bar-inner nav { display: none; }'), 'mobile top nav should not be hidden');
  assert.ok(styleCss.includes('dialog.inbox-drawer'), 'style.css missing inbox drawer styles');
  assert.ok(styleCss.includes('#notice.actionable'), 'style.css missing actionable toast styles');
});
