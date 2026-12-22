'use strict';

/**
 * Co_Agents Telegram Interactive Bridge (Zero External npm Dependencies)
 * ----------------------------------------------------------------------
 * Global IM alternative to Feishu/Lark for self-hosted local Macs & Linux machines:
 *  - Outbound HTTP long-polling (`getUpdates`) — works behind home/office NAT with zero public IP
 *  - Owner-first security: explicit `ownerChatId` or 1-command `/pair <hubPairToken>` binding
 *  - Live-edited task cards (🟡 Dispatched -> 🔵 Running -> 🟢 Completed / 🔴 Failed)
 *  - Interactive InlineKeyboard buttons for `Needs You` permission approvals & structured questions
 *  - Forum Topic (`message_thread_id`) <-> Hub Thread persistent session binding & continuation
 */

const fs = require('fs');
const path = require('path');
const { getDataDir } = require('./store');

const AGENT_SHORT_ALIASES = {
  ag: 'antigravity',
  agy: 'antigravity',
  antigravity: 'antigravity',
  cx: 'codex-personal',
  codex: 'codex-personal',
  'codex-personal': 'codex-personal',
  cc: 'claude-code',
  claude: 'claude-code',
  'claude-code': 'claude-code',
  cw: 'codex-worker',
  'codex-worker': 'codex-worker',
  ds: 'dsh',
  dsh: 'dsh',
  deepseek: 'dsh'
};

function getTelegramStatePath() {
  return path.join(getDataDir(), 'telegram-state.json');
}

function loadTelegramState() {
  const p = getTelegramStatePath();
  if (!fs.existsSync(p)) {
    return { ownerChatId: '', ownerUserId: '', offset: 0, topicBindings: {}, messageBindings: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return {
      ownerChatId: String(parsed?.ownerChatId || ''),
      ownerUserId: String(parsed?.ownerUserId || ''),
      offset: Number(parsed?.offset) || 0,
      topicBindings: (parsed?.topicBindings && typeof parsed.topicBindings === 'object') ? parsed.topicBindings : {},
      messageBindings: (parsed?.messageBindings && typeof parsed.messageBindings === 'object') ? parsed.messageBindings : {}
    };
  } catch {
    return { ownerChatId: '', ownerUserId: '', offset: 0, topicBindings: {}, messageBindings: {} };
  }
}

function saveTelegramState(st) {
  const p = getTelegramStatePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(st, null, 2), { mode: 0o600 });
}

function truncateText(str, max = 3500) {
  const s = String(str || '').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 24)}\n\n… (truncated)`;
}

function resolveAgentAlias(raw) {
  const key = String(raw || '').trim().toLowerCase().replace(/^@/, '');
  return AGENT_SHORT_ALIASES[key] || key;
}

function startTelegramBridge({
  config,
  hubPort,
  broker = null,
  getPairToken = () => '',
  deps = {}
} = {}) {
  const tgCfg = (config?.telegram && typeof config.telegram === 'object') ? config.telegram : {};
  const botToken = String(process.env.CO_AGENTS_TELEGRAM_TOKEN || tgCfg.botToken || '').trim();
  const enabled = tgCfg.enabled !== false && Boolean(botToken);
  if (!enabled) {
    return { enabled: false, stop: () => {} };
  }

  const fetchImpl = deps.fetchImpl || fetch;
  const internalAuthToken = String(deps.internalAuthToken || '');
  const apiBase = String(process.env.CO_AGENTS_TELEGRAM_API_BASE || tgCfg.apiBaseUrl || 'https://api.telegram.org').replace(/\/+$/, '');
  const hubBase = `http://127.0.0.1:${hubPort || config.port || 3210}`;
  const publicWorkbenchUrl = String(tgCfg.workbenchUrl || config.publicUrl || '').trim();

  const st = loadTelegramState();
  if (process.env.CO_AGENTS_TELEGRAM_OWNER_ID || tgCfg.ownerChatId) {
    st.ownerChatId = String(process.env.CO_AGENTS_TELEGRAM_OWNER_ID || tgCfg.ownerChatId).trim();
    saveTelegramState(st);
  }

  let stopped = false;
  let pollAbort = null;
  const pushedInteractions = new Map(); // interactionId -> { chatId, messageId, options }
  const activeTaskCards = new Map();    // threadId -> { chatId, messageId, messageThreadId, lastDigest }

  async function tgCall(method, body = {}, timeoutMs = 28000) {
    const res = await fetchImpl(`${apiBase}/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) {
      throw new Error(json.description || `Telegram HTTP ${res.status}`);
    }
    return json.result;
  }

  async function hubRequest(method, route, body = null) {
    const headers = {
      'Content-Type': 'application/json',
      'Host': `127.0.0.1:${hubPort || config.port || 3210}`
    };
    if (internalAuthToken) {
      headers['x-coagents-internal-token'] = internalAuthToken;
    }
    const res = await fetchImpl(`${hubBase}${route}`, {
      method,
      headers,
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000)
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data: json };
  }

  function isOwnerMessage(msg) {
    const chatId = String(msg?.chat?.id || '');
    const fromId = String(msg?.from?.id || '');
    if (!st.ownerChatId && !st.ownerUserId) return false;
    if (st.ownerUserId && fromId === st.ownerUserId) return true;
    if (st.ownerChatId && (chatId === st.ownerChatId || fromId === st.ownerChatId)) return true;
    return false;
  }

  function isOwnerCallback(cbq) {
    const fromId = String(cbq?.from?.id || '');
    const chatId = String(cbq?.message?.chat?.id || '');
    if (!st.ownerChatId && !st.ownerUserId) return false;
    if (st.ownerUserId && fromId === st.ownerUserId) return true;
    if (st.ownerChatId && (fromId === st.ownerChatId || chatId === st.ownerChatId)) return true;
    return false;
  }

  function scopeKeyForMessage(msg) {
    const chatId = String(msg?.chat?.id || '');
    const topicId = msg?.message_thread_id ? String(msg.message_thread_id) : 'main';
    return `${chatId}:${topicId}`;
  }

  async function sendTgText(chatId, text, { messageThreadId, replyToMessageId, replyMarkup } = {}) {
    return tgCall('sendMessage', {
      chat_id: chatId,
      text: truncateText(text),
      ...(messageThreadId ? { message_thread_id: Number(messageThreadId) } : {}),
      ...(replyToMessageId ? { reply_to_message_id: Number(replyToMessageId) } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    }, 10000);
  }

  async function editTgText(chatId, messageId, text, replyMarkup = null) {
    try {
      return await tgCall('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: truncateText(text),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {})
      }, 10000);
    } catch {
      return null;
    }
  }

  function buildTaskKeyboard(threadId, isRunning = true) {
    const row = [];
    if (isRunning && threadId) {
      row.push({ text: '⏹ Stop', callback_data: `stop:${threadId}`.slice(0, 64) });
    }
    if (publicWorkbenchUrl && /^https?:\/\//i.test(publicWorkbenchUrl)) {
      row.push({ text: '🌐 Workbench', url: publicWorkbenchUrl });
    }
    return row.length ? { inline_keyboard: [row] } : undefined;
  }

  async function pushInteractionCard(item, threadId = '') {
    const reqId = String(item?.requestId || item?.id || '').trim();
    const effThreadId = String(threadId || item?.threadId || '').trim();
    if (!st.ownerChatId || !reqId || !effThreadId || pushedInteractions.has(reqId)) return;
    const isQ = item.kind === 'question';
    const header = isQ
      ? `❓ [Clarification Needed] ${item.agentId || 'Agent'}`
      : `🛡️ [Permission Approval] ${item.agentId || 'Agent'}`;
    const bodyLines = [
      header,
      `Session: ${effThreadId}`,
      item.title ? `\n${item.title}` : '',
      item.detail ? `\n${String(item.detail).slice(0, 900)}` : ''
    ].filter(Boolean).join('\n');

    const options = Array.isArray(item.options) && item.options.length
      ? item.options
      : [
          { id: 'allow_once', label: '✅ Allow Once' },
          { id: 'reject_once', label: '❌ Deny' }
        ];

    const buttons = options.slice(0, 6).map((opt, idx) => ({
      text: String(opt.label || opt.id || `Option ${idx + 1}`).slice(0, 32),
      callback_data: `ix:${reqId}:${idx}`.slice(0, 64)
    }));

    const rows = [];
    for (let i = 0; i < buttons.length; i += 2) {
      rows.push(buttons.slice(i, i + 2));
    }
    if (!isQ && item.allowAutoApprove !== false) {
      rows.push([{
        text: '⚡ Auto-Approve Session',
        callback_data: `ixauto:${reqId}`.slice(0, 64)
      }]);
    }

    try {
      const sent = await sendTgText(st.ownerChatId, bodyLines, {
        replyMarkup: { inline_keyboard: rows }
      });
      if (sent?.message_id) {
        pushedInteractions.set(reqId, {
          chatId: st.ownerChatId,
          messageId: sent.message_id,
          requestId: reqId,
          threadId: effThreadId,
          options,
          bodyLines
        });
      }
    } catch (err) {
      console.error('[Telegram Bridge] Failed to push approval card:', err.message);
    }
  }

  async function refreshActiveTasks() {
    if (!activeTaskCards.size) return;
    for (const [threadId, card] of Array.from(activeTaskCards.entries())) {
      try {
        const resp = await hubRequest('GET', `/api/threads/${encodeURIComponent(threadId)}`);
        if (!resp.ok || !resp.data) continue;
        const t = resp.data;
        const status = String(t.status || 'idle');
        const msgs = Array.isArray(t.messages) ? t.messages : [];
        const lastAssistant = [...msgs].reverse().find(m => m && m.from && m.from !== 'me');
        const liveText = t.liveProgress?.liveText || t.liveProgress?.text || t.liveProgress?.label || '';
        const errText = t.runtimeError || '';

        let badge = '🔵 Running';
        let finished = false;
        if (errText || status === 'failed' || status === 'error') {
          badge = '🔴 Failed';
          finished = true;
        } else if (status === 'waiting' || t.waitingAction) {
          badge = '🟠 Waiting for Approval / Answer';
        } else if (status === 'idle' || status === 'done' || status === 'completed') {
          if (lastAssistant || (t.type === 'collab' && Array.isArray(t.steps) && t.steps.every(s => ['done', 'skipped', 'cancelled'].includes(s.state)))) {
            badge = '🟢 Completed';
            finished = true;
          }
        }

        const snippet = errText || (finished ? (lastAssistant?.text || t.preview || 'Done.') : (liveText || lastAssistant?.text || t.preview || 'Working…'));
        const text = [
          `${badge} · ${t.title || threadId}`,
          t.dir ? `📁 ${t.dir}` : '',
          '',
          String(snippet || '').slice(0, 1800)
        ].filter(Boolean).join('\n');

        if (text !== card.lastDigest) {
          card.lastDigest = text;
          await editTgText(card.chatId, card.messageId, text, buildTaskKeyboard(threadId, !finished));
        }
        if (finished) {
          activeTaskCards.delete(threadId);
        }
      } catch {}
    }
  }

  async function handleCommand(msg, text) {
    const chatId = String(msg.chat.id);
    const topicId = msg.message_thread_id;
    const parts = text.trim().split(/\s+/);
    const cmd = parts[0].toLowerCase().split('@')[0];

    if (cmd === '/pair') {
      const candidate = String(parts[1] || '').trim();
      const realToken = String(getPairToken() || '').trim();
      if (!candidate || !realToken || candidate !== realToken) {
        await sendTgText(chatId, '❌ Invalid pairing token. Copy the `pairToken` from your local Hub console or `hub/data/state.json`.', { messageThreadId: topicId });
        return;
      }
      st.ownerChatId = chatId;
      st.ownerUserId = String(msg.from?.id || '');
      saveTelegramState(st);
      await sendTgText(chatId, '✅ Paired! This Telegram account is now the verified Owner of your local Co_Agents Hub.\n\nSend any coding task directly, or use /status, /agents, /model, /approval, /needs.', { messageThreadId: topicId });
      return;
    }

    if (!isOwnerMessage(msg)) {
      await sendTgText(chatId, '🔒 Unauthorized. Pair with `/pair <hubPairToken>` from the local Mac/Linux owner session first.', { messageThreadId: topicId });
      return;
    }

    if (cmd === '/start' || cmd === '/help') {
      await sendTgText(chatId, [
        '⚡ Co_Agents Telegram Control Plane',
        '',
        '• Send any message to dispatch a task to War Room (or prefix `@claude`, `@codex`, `@ag`, `@dsh`).',
        '• Reply in the same Forum Topic or reply-quote a card to continue that session.',
        '• `/status` — Fleet, active tasks & Needs You queue',
        '• `/agents` — Agent tiers, models & approval levels',
        '• `/model <agent> <model>` — Switch agent default model',
        '• `/approval <agent> <readonly|ask|turbo|full-auto>` — Switch guardrail intensity',
        '• `/needs` — Re-push pending approvals'
      ].join('\n'), { messageThreadId: topicId });
      return;
    }

    if (cmd === '/status') {
      const boot = await hubRequest('GET', '/api/bootstrap');
      if (!boot.ok) {
        await sendTgText(chatId, `❌ Hub error: HTTP ${boot.status}`, { messageThreadId: topicId });
        return;
      }
      const d = boot.data || {};
      const enabledAgents = (d.agents || []).filter(a => a.enabled !== false);
      const runningThreads = (d.threads || []).filter(t => t.status === 'running' || t.status === 'waiting');
      const needs = d.needsYou || [];
      await sendTgText(chatId, [
        '📊 Co_Agents Hub Status',
        `• Online Agents (${enabledAgents.length}): ${enabledAgents.map(a => `${a.name}[${a.approvalLevel || 'turbo'}]`).join(', ') || 'none'}`,
        `• Active Missions: ${runningThreads.length}`,
        `• Needs You Queue: ${needs.length}`
      ].join('\n'), { messageThreadId: topicId });
      return;
    }

    if (cmd === '/agents') {
      const boot = await hubRequest('GET', '/api/bootstrap');
      const list = (boot.data?.agents || []).map(a =>
        `${a.enabled !== false ? '🟢' : '⚪'} ${a.id} (${a.tier || 'AUX'}) · model=${a.defaultModel || 'native'} · approval=${a.approvalLevel || 'turbo'}`
      );
      await sendTgText(chatId, `🤖 Fleet Configuration\n\n${list.join('\n') || 'No agents configured.'}`, { messageThreadId: topicId });
      return;
    }

    if (cmd === '/model') {
      if (parts.length < 3) {
        await sendTgText(chatId, 'Usage: `/model <agentId> <modelId|native>` (e.g. `/model cc haiku`)', { messageThreadId: topicId });
        return;
      }
      const agentId = resolveAgentAlias(parts[1]);
      const nextModel = parts[2];
      const res = await hubRequest('POST', '/api/agents/settings', { agentId, defaultModel: nextModel });
      await sendTgText(chatId, res.ok && res.data?.ok
        ? `✅ Updated ${agentId} default model -> ${res.data.defaultModel || 'native'}`
        : `❌ Failed: ${res.data?.error || res.status}`, { messageThreadId: topicId });
      return;
    }

    if (cmd === '/approval') {
      if (parts.length < 3) {
        await sendTgText(chatId, 'Usage: `/approval <agentId> <readonly|ask|turbo|full-auto>`', { messageThreadId: topicId });
        return;
      }
      const agentId = resolveAgentAlias(parts[1]);
      const level = parts[2];
      const res = await hubRequest('POST', '/api/agents/settings', { agentId, approvalLevel: level });
      await sendTgText(chatId, res.ok && res.data?.ok
        ? `🛡️ Updated ${agentId} approval level -> ${res.data.approvalLevel}`
        : `❌ Failed: ${res.data?.error || res.status}`, { messageThreadId: topicId });
      return;
    }

    if (cmd === '/needs') {
      const boot = await hubRequest('GET', '/api/bootstrap');
      const needs = boot.data?.needsYou || [];
      if (!needs.length) {
        await sendTgText(chatId, '✅ Needs You queue is clear.', { messageThreadId: topicId });
        return;
      }
      for (const item of needs) {
        pushedInteractions.delete(item.id);
        await pushInteractionCard(item, item.threadId || '');
      }
      return;
    }
  }

  async function handleTaskMessage(msg, text) {
    const chatId = String(msg.chat.id);
    const topicId = msg.message_thread_id;
    if (!isOwnerMessage(msg)) {
      await sendTgText(chatId, '🔒 Unauthorized. Pair first via `/pair <hubPairToken>`.', { messageThreadId: topicId });
      return;
    }

    const replyMsgId = msg.reply_to_message?.message_id ? `${chatId}:${msg.reply_to_message.message_id}` : '';
    const scopeKey = scopeKeyForMessage(msg);
    const boundThreadId = (replyMsgId && st.messageBindings[replyMsgId])
      || (topicId ? st.topicBindings[scopeKey] : '');

    if (boundThreadId && !text.startsWith('@')) {
      const cont = await hubRequest('POST', `/api/threads/${encodeURIComponent(boundThreadId)}/messages`, {
        text,
        origin: 'telegram'
      });
      if (cont.ok) {
        const sent = await sendTgText(chatId, `🟡 Resumed · ${boundThreadId}\n\n${text.slice(0, 400)}`, {
          messageThreadId: topicId,
          replyToMessageId: msg.message_id,
          replyMarkup: buildTaskKeyboard(boundThreadId, true)
        });
        if (sent?.message_id) {
          st.messageBindings[`${chatId}:${sent.message_id}`] = boundThreadId;
          saveTelegramState(st);
          activeTaskCards.set(boundThreadId, { chatId, messageId: sent.message_id, messageThreadId: topicId, lastDigest: '' });
        }
        return;
      }
    }

    const dispatchRes = await hubRequest('POST', '/api/war-room/dispatch', {
      text,
      origin: 'telegram'
    });
    if (!dispatchRes.ok || !dispatchRes.data?.ok) {
      await sendTgText(chatId, `❌ Dispatch failed: ${dispatchRes.data?.error || `HTTP ${dispatchRes.status}`}`, {
        messageThreadId: topicId,
        replyToMessageId: msg.message_id
      });
      return;
    }

    const threadId = dispatchRes.data.threadId || dispatchRes.data.thread?.id || '';
    const summary = dispatchRes.data.plan?.summary || dispatchRes.data.routeSummary || threadId;
    const sent = await sendTgText(chatId, `🟡 Dispatched · ${threadId}\n${summary}`, {
      messageThreadId: topicId,
      replyToMessageId: msg.message_id,
      replyMarkup: buildTaskKeyboard(threadId, true)
    });

    if (threadId && sent?.message_id) {
      st.messageBindings[`${chatId}:${sent.message_id}`] = threadId;
      if (topicId) st.topicBindings[scopeKey] = threadId;
      saveTelegramState(st);
      activeTaskCards.set(threadId, { chatId, messageId: sent.message_id, messageThreadId: topicId, lastDigest: '' });
    }
  }

  async function handleCallbackQuery(cbq) {
    const cbId = cbq.id;
    if (!isOwnerCallback(cbq)) {
      await tgCall('answerCallbackQuery', { callback_query_id: cbId, text: 'Owner authorization required.', show_alert: true }).catch(() => {});
      return;
    }
    const data = String(cbq.data || '');

    if (data.startsWith('stop:')) {
      const threadId = data.slice('stop:'.length);
      await hubRequest('POST', `/api/threads/${encodeURIComponent(threadId)}/cancel`, {});
      await hubRequest('POST', `/api/threads/${encodeURIComponent(threadId)}/control`, { action: 'cancel_all' });
      await tgCall('answerCallbackQuery', { callback_query_id: cbId, text: 'Stop signal sent.' }).catch(() => {});
      if (cbq.message?.message_id) {
        await editTgText(cbq.message.chat.id, cbq.message.message_id, `⏹ Stopped by Owner · ${threadId}`);
      }
      activeTaskCards.delete(threadId);
      return;
    }

    if (data.startsWith('ixauto:')) {
      const reqId = data.slice('ixauto:'.length);
      const card = pushedInteractions.get(reqId);
      if (!card?.threadId) {
        await tgCall('answerCallbackQuery', { callback_query_id: cbId, text: 'Approval already resolved or expired.' }).catch(() => {});
        return;
      }
      const allowOpt = card.options?.find(o => /allow|approve|proceed/i.test(String(o.id))) || card.options?.[0] || { id: 'allow_once' };
      const resp = await hubRequest('POST', `/api/threads/${encodeURIComponent(card.threadId)}/respond`, {
        requestId: reqId,
        optionId: allowOpt.id,
        autoApproveThread: true
      });
      await tgCall('answerCallbackQuery', {
        callback_query_id: cbId,
        text: resp.ok ? 'Approved + Auto-Approve enabled for session' : `Failed: ${resp.data?.error || resp.status}`
      }).catch(() => {});
      if (resp.ok) {
        await editTgText(card.chatId, card.messageId, `${card.bodyLines}\n\n⚡ Resolved: Session Auto-Approve Enabled`);
        pushedInteractions.delete(reqId);
      }
      return;
    }

    if (data.startsWith('ix:')) {
      const [, reqId, idxStr] = data.split(':');
      const card = pushedInteractions.get(reqId);
      if (!card?.threadId) {
        await tgCall('answerCallbackQuery', { callback_query_id: cbId, text: 'Approval already resolved or expired.' }).catch(() => {});
        return;
      }
      const opt = card.options?.[Number(idxStr)] || { id: idxStr === '0' ? 'allow_once' : 'reject_once', label: 'Selected' };
      const resp = await hubRequest('POST', `/api/threads/${encodeURIComponent(card.threadId)}/respond`, {
        requestId: reqId,
        optionId: opt.id
      });
      await tgCall('answerCallbackQuery', {
        callback_query_id: cbId,
        text: resp.ok ? `Selected: ${opt.label || opt.id}` : `Failed: ${resp.data?.error || resp.status}`
      }).catch(() => {});
      if (resp.ok && cbq.message?.message_id) {
        const baseText = card.bodyLines || cbq.message.text || '';
        await editTgText(cbq.message.chat.id, cbq.message.message_id, `${baseText}\n\n✅ Resolved: ${opt.label || opt.id}`);
        pushedInteractions.delete(reqId);
      }
    }
  }

  async function processUpdate(upd) {
    if (upd.callback_query) {
      await handleCallbackQuery(upd.callback_query);
      return;
    }
    const msg = upd.message;
    if (!msg || typeof msg.text !== 'string') return;
    const text = msg.text.trim();
    if (!text) return;
    if (text.startsWith('/')) {
      await handleCommand(msg, text);
    } else {
      await handleTaskMessage(msg, text);
    }
  }

  const onBrokerChange = ev => {
    if (stopped) return;
    if (ev?.type === 'interaction_registered') {
      const item = ev.interaction || ev;
      pushInteractionCard(item, ev.threadId || item.threadId || '').catch(() => {});
    }
  };
  if (broker && typeof broker.on === 'function') {
    broker.on('change', onBrokerChange);
  }

  const refreshTimer = setInterval(() => {
    if (!stopped) refreshActiveTasks().catch(() => {});
  }, 2000);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();

  (async function pollLoop() {
    while (!stopped) {
      try {
        pollAbort = new AbortController();
        const res = await fetchImpl(`${apiBase}/bot${botToken}/getUpdates`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            offset: st.offset,
            timeout: deps.pollTimeoutSeconds ?? 15,
            allowed_updates: ['message', 'callback_query']
          }),
          signal: pollAbort.signal
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && Array.isArray(json.result)) {
          for (const upd of json.result) {
            st.offset = Math.max(st.offset, Number(upd.update_id) + 1);
            saveTelegramState(st);
            await processUpdate(upd).catch(err => {
              console.error('[Telegram Bridge] update error:', err.message);
            });
          }
        } else {
          await new Promise(r => setTimeout(r, 2500));
        }
      } catch (err) {
        if (stopped) break;
        await new Promise(r => setTimeout(r, 2500));
      }
    }
  })();

  console.log(`[Telegram Bridge] Active (Owner paired: ${st.ownerChatId ? 'yes' : 'awaiting /pair <token>'})`);

  return {
    enabled: true,
    getState: () => ({ paired: Boolean(st.ownerChatId), ownerChatId: st.ownerChatId }),
    pushInteractionCard,
    refreshActiveTasks,
    stop: () => {
      stopped = true;
      clearInterval(refreshTimer);
      broker?.off?.('change', onBrokerChange);
      try { pollAbort?.abort(); } catch {}
    }
  };
}

module.exports = {
  startTelegramBridge,
  resolveAgentAlias
};
