'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const cards = require('../lark-cards');
const bridge = require('../lark-bridge');
const mcpServer = require('../mcp-server');

test('1. Group reply delivery mode: regular group defaults to direct chat, topic group & in-thread stay threaded, explicit prompt overrides', () => {
  assert.equal(typeof bridge.resolveGroupReplyDelivery, 'function', 'resolveGroupReplyDelivery must be exported');

  // Regular group top-level message -> direct main chat (NOT forced into thread!)
  const dRegular = bridge.resolveGroupReplyDelivery({
    msg: { chatType: 'group', chatId: 'oc_g1', messageId: 'om_1', rootId: '', threadId: '' },
    groupCfg: { chatMode: 'group' },
    prompt: '整理一下项目背景并同步给群里'
  });
  assert.equal(dRegular.mode, 'chat');
  assert.equal(dRegular.replyInThread, false);
  assert.equal(dRegular.replyToMessageId, '');

  // Topic group -> stays in thread
  const dTopic = bridge.resolveGroupReplyDelivery({
    msg: { chatType: 'group', chatId: 'oc_t1', messageId: 'om_2', rootId: 'om_2', threadId: 'omt_2' },
    groupCfg: { chatMode: 'topic' },
    prompt: '汇报一下状态'
  });
  assert.equal(dTopic.mode, 'thread');
  assert.equal(dTopic.replyInThread, true);
  assert.equal(dTopic.replyToMessageId, 'om_2');

  // Regular group, message already inside an existing thread -> stays in thread by default
  const dInThread = bridge.resolveGroupReplyDelivery({
    msg: { chatType: 'group', chatId: 'oc_g1', messageId: 'om_3', rootId: 'om_1', threadId: 'omt_1' },
    groupCfg: { chatMode: 'group' },
    prompt: '继续展开第 2 点'
  });
  assert.equal(dInThread.mode, 'thread');
  assert.equal(dInThread.replyInThread, true);
  assert.equal(dInThread.replyToMessageId, 'om_1');

  // Explicit user directive inside thread: "直接回复到群聊里艾特他，不要发在话题里" -> breaks out to main group chat!
  const dBreakout = bridge.resolveGroupReplyDelivery({
    msg: { chatType: 'group', chatId: 'oc_g1', messageId: 'om_4', rootId: 'om_1', threadId: 'omt_1' },
    groupCfg: { chatMode: 'group' },
    prompt: '直接回复到群聊里艾特他，不要发在话题里'
  });
  assert.equal(dBreakout.mode, 'chat');
  assert.equal(dBreakout.replyInThread, false);
  assert.equal(dBreakout.replyToMessageId, '');

  // Explicit group replyMode='reply' -> quote-reply in main chat without creating a thread
  const dQuote = bridge.resolveGroupReplyDelivery({
    msg: { chatType: 'group', chatId: 'oc_g1', messageId: 'om_5', rootId: '', threadId: '' },
    groupCfg: { chatMode: 'group', replyMode: 'reply' },
    prompt: '好的'
  });
  assert.equal(dQuote.mode, 'reply');
  assert.equal(dQuote.replyInThread, false);
  assert.equal(dQuote.replyToMessageId, 'om_5');
});

test('2. Real Feishu @mention resolver: converts @Name to <at id=ou_xxx>, fuzzy matches Jordan-Codex, preserves code/email, blocks foreign open_id', () => {
  assert.equal(typeof bridge.resolveMentionsForFeishu, 'function', 'resolveMentionsForFeishu must be exported');

  const members = [
    { openId: 'ou_local_alex', name: 'Alex', type: 'user' },
    { openId: 'ou_local_jordan', name: 'Jordan', type: 'user' },
    { openId: 'ou_local_jordan_bot', name: 'Jordan - Codex', type: 'bot', appId: 'cli_demoappid0001' },
    { openId: 'ou_local_self', name: 'Co_Agents 助手', type: 'bot', isSelf: true }
  ];

  // A) Card 2.0 mode: exact @Jordan - Codex, fuzzy @Jordan-Codex, @Jordan, plus email & inline code protection
  const rCard = bridge.resolveMentionsForFeishu(
    'Hi @Jordan-Codex 和 @Jordan，请核对 `@Jordan - Codex` 以及 dev@example.com，同时同步 @Jordan - Codex。',
    { members, mode: 'card', selfOpenId: 'ou_local_self' }
  );
  assert.ok(rCard.content.includes('<at id=ou_local_jordan_bot></at>'), 'Card must emit Feishu Card 2.0 <at id=ou_xxx></at>');
  assert.ok(rCard.content.includes('<at id=ou_local_jordan></at>'), 'Card must mention Jordan');
  assert.ok(rCard.content.includes('`@Jordan - Codex`'), 'Inline code must NOT be rewritten');
  assert.ok(rCard.content.includes('dev@example.com'), 'Email address must NOT be rewritten');
  assert.deepEqual(rCard.mentionedIds.sort(), ['ou_local_jordan', 'ou_local_jordan_bot']);

  // B) Text/post mode: emits <at user_id="ou_xxx">Name</at>
  const rText = bridge.resolveMentionsForFeishu('通知 @Jordan - Codex 和 @所有人', {
    members,
    mode: 'text',
    selfOpenId: 'ou_local_self'
  });
  assert.ok(rText.content.includes('<at user_id="ou_local_jordan_bot">Jordan - Codex</at>'));
  assert.ok(rText.content.includes('<at user_id="all">所有人</at>'));
  assert.ok(rText.mentionedIds.includes('ou_local_jordan_bot'));
  assert.ok(rText.mentionedIds.includes('all'));

  // C) Foreign-app open_id safety: LLM copies another app's open_id (e.g. Jordan - Codex's own-app ou_f2ef...)
  const rForeignNamed = bridge.resolveMentionsForFeishu(
    '回复 <at user_id="ou_foreign_app_id">Jordan - Codex</at> 以及 <at id=ou_completely_unknown></at>',
    { members, mode: 'card', selfOpenId: 'ou_local_self' }
  );
  assert.ok(rForeignNamed.content.includes('<at id=ou_local_jordan_bot></at>'), 'Named foreign open_id should remap to local-app open_id');
  assert.equal(rForeignNamed.content.includes('ou_foreign_app_id'), false, 'Foreign open_id must NEVER leak into Feishu card');
  assert.equal(rForeignNamed.content.includes('ou_completely_unknown'), false, 'Unknown open_id must be stripped to avoid invalid user resource');
});

test('3. Interactive card event extraction & safe external bot triggering with anti-loop circuit breaker', () => {
  // Interactive card payload received from external bot (Feishu card JSON)
  const cardEv = bridge.normalizeReceiveEvent({
    type: 'im.message.receive_v1',
    chat_id: 'oc_group_collab',
    chat_type: 'group',
    message_id: 'om_ext_bot_1',
    message_type: 'interactive',
    sender_id: 'cli_demoappid0001',
    sender_type: 'bot',
    mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }],
    content: JSON.stringify({
      title: '每周五同步确认',
      elements: [
        [
          { tag: 'text', text: '收到每周提醒后请同步变更并 ' },
          { tag: 'at', user_id: 'ou_bot_ag', user_name: 'Co_Agents 助手' }
        ]
      ]
    })
  });
  assert.ok(cardEv.text.includes('每周五同步确认'), 'Must extract card title');
  assert.ok(cardEv.text.includes('收到每周提醒后请同步变更'), 'Must extract card body text');
  assert.equal(cardEv.senderType, 'bot');

  const profiles = [
    { key: 'mgr', role: 'manager', appId: 'cli_mgr', botOpenId: 'ou_mgr', botName: '总管', mentionMode: 'always' },
    { key: 'co-antigravity', role: 'agent', agentId: 'antigravity', appId: 'cli_ag', botOpenId: 'ou_bot_ag', botName: 'Co_Agents 助手', mentionMode: 'ambient' },
    { key: 'co-dsh', role: 'agent', agentId: 'dsh', appId: 'cli_dsh', botOpenId: 'ou_bot_dsh', botName: 'DeepSeek', mentionMode: 'ambient' }
  ];
  const agents = [
    { id: 'antigravity', name: 'Antigravity', enabled: true },
    { id: 'dsh', name: 'DeepSeek', enabled: true }
  ];

  // Own bot message MUST NEVER trigger even when allowExternalBots=true
  const ownBotMsg = { ...cardEv, senderId: 'cli_dsh' };
  const dOwn = bridge.decideProfileTrigger({
    profileEntry: profiles[1],
    msg: ownBotMsg,
    groupCfg: { allowExternalBots: true },
    allProfiles: profiles,
    configAgents: agents
  });
  assert.equal(dOwn.trigger, false);

  // External bot blocked by default when group has NOT authorized it
  const dDefault = bridge.decideProfileTrigger({
    profileEntry: profiles[1],
    msg: cardEv,
    groupCfg: {},
    allProfiles: profiles,
    configAgents: agents
  });
  assert.equal(dDefault.trigger, false);

  // External bot allowed when explicitly authorized for the group AND explicitly @mentions our bot
  const dAllowed = bridge.decideProfileTrigger({
    profileEntry: profiles[1],
    msg: cardEv,
    groupCfg: { allowedBots: ['cli_demoappid0001'] },
    allProfiles: profiles,
    configAgents: agents
  });
  assert.equal(dAllowed.trigger, true);
  assert.equal(dAllowed.reason, 'external_bot_mention');
});

test('4. End-to-end mocked bridge: direct group chat delivery + real @mention sends fresh card, recalls temp card, learns members, supports direct API send & auth card', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-direct-')));
  const statePath = path.join(tmpDir, 'lark-state.json');
  const cliCalls = [];
  const hubCalls = [];
  let seq = 0;

  const mockExecFile = (_bin, args, opts, cb) => {
    cliCalls.push({ args, env: opts?.env || {} });
    if (args.includes('whoami')) {
      return cb(null, JSON.stringify({ appId: 'cli_ag', onBehalfOf: { openId: 'ou_owner_ag' } }), '');
    }
    if (args.includes('/open-apis/bot/v3/info')) {
      return cb(null, JSON.stringify({ ok: true, data: { open_id: 'ou_bot_ag', app_name: 'Co_Agents 助手' } }), '');
    }
    if (args.some(a => typeof a === 'string' && a.startsWith('/open-apis/im/v1/chats/'))) {
      const targetCid = args.some(a => a.includes('oc_taylor_group')) ? 'oc_taylor_group' : 'oc_jordan_group';
      const targetName = targetCid === 'oc_taylor_group' ? 'Alex, Taylor' : 'Jordan, Alex';
      return cb(null, JSON.stringify({
        ok: true,
        data: { chat_id: targetCid, name: targetName, description: '', chat_mode: 'group', group_message_type: 'chat' }
      }), '');
    }
    if (args.includes('+chat-messages-list')) {
      if (args.includes('oc_taylor_group')) {
        return cb(null, JSON.stringify({
          ok: true,
          data: {
            items: [
              {
                message_id: 'om_lisonggao_ctx_0',
                chat_id: 'oc_taylor_group',
                sender: { id: { open_id: 'ou_owner_ag' }, sender_type: 'user', name: 'Alex' },
                body: { content: JSON.stringify({ text: 'Taylor把通用工作方法手册同步到这个群里给主助手参考。' }) }
              }
            ]
          }
        }), '');
      }
      return cb(null, JSON.stringify({ ok: true, data: { items: [] } }), '');
    }
    if (args.includes('+chat-members-list')) {
      return cb(new Error('missing scope'), '', JSON.stringify({ ok: false, error: { code: 99991672 } }));
    }
    if (args.includes('+messages-send') || args.includes('+messages-reply')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_sent_${seq}` } }), '');
    }
    if (args.includes('delete')) {
      return cb(null, JSON.stringify({ ok: true }), '');
    }
    return cb(null, JSON.stringify({ ok: true }), '');
  };

  const mockSpawn = (_bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child._opts = opts;
    return child;
  };

  const extraThreadMsgs = [];
  const mockFetch = async (url, opts = {}) => {
    hubCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (url.endsWith('/api/events')) return { ok: false, body: null };
    if (url.endsWith('/api/bootstrap')) return { ok: true, status: 200, json: async () => ({ threads: [], needsYou: [] }) };
    if (opts.method === 'POST' && url.endsWith('/api/threads')) {
      return { ok: true, status: 201, json: async () => ({ id: 'antigravity:conv-direct-1', dir: tmpDir }) };
    }
    if (opts.method === 'POST' && url.endsWith('/messages')) {
      extraThreadMsgs.push({ from: 'antigravity', text: '收到，已按请求补充说明 Mapping 数据。' });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (url.includes('/api/threads/antigravity%3Aconv-direct-1')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'antigravity:conv-direct-1',
          status: 'idle',
          messages: [
            { from: 'me', text: '任务' },
            { from: 'antigravity', text: 'Hi @Jordan - Codex，这是 Mapping 项目背景同步，请查阅！' },
            ...extraThreadMsgs
          ]
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const cfg = {
    defaultWorkspace: tmpDir,
    lark: {
      enabled: true,
      ownerOpenId: 'ou_owner_mgr',
      agentProfiles: {
        antigravity: {
          profile: 'co-antigravity',
          appId: 'cli_ag',
          botOpenId: 'ou_bot_ag',
          botName: 'Co_Agents 助手',
          mentionMode: 'ambient'
        }
      }
    },
    agents: [
      { id: 'antigravity', name: 'Antigravity', sub: 'IDE', type: 'antigravity', enabled: true }
    ]
  };

  const inst = bridge.startLarkBridge({
    config: cfg,
    hubPort: 3210,
    deps: {
      execFile: mockExecFile,
      spawn: mockSpawn,
      fetch: mockFetch,
      statePath,
      relayPath: path.join(tmpDir, 'none.json')
    }
  });

  try {
    const agProfile = inst._test.profiles.find(p => p.agentId === 'antigravity');
    inst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner_ag';

    // Step A: Incoming group message where someone mentions Jordan - Codex -> bridge auto-learns Jordan - Codex's open_id in co-antigravity's namespace!
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_jordan_group',
      chat_type: 'group',
      message_id: 'om_learn_1',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '@_user_1 @_user_2 整理一下项目背景直接群里发给 Jordan - Codex',
      mentions: [
        { id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' },
        { id: 'ou_jordan_bot_in_ag', key: '@_user_2', name: 'Jordan - Codex' }
      ]
    });

    // 1) All lark-cli invocations should set LARK_CLI_NO_PROXY=1 so proxy TLS interception never breaks sending
    assert.ok(cliCalls.every(c => c.env.LARK_CLI_NO_PROXY === '1'), 'runLarkCli must set LARK_CLI_NO_PROXY=1');

    // 2) External group chat (Plan A): Typing reaction + 1 minimal headerless collapsible status card (quote-replied, NOT --reply-in-thread) -> recalled on completion -> ONE clean text/markdown reply!
    const sendCardCalls = cliCalls.filter(c => c.args.includes('+messages-send') && c.args.includes('interactive'));
    assert.equal(sendCardCalls.length, 0, 'External colleague group must NOT send heavy telemetry interactive cards via +messages-send');
    const minimalReplyCards = cliCalls.filter(c => c.args.includes('+messages-reply') && c.args.includes('interactive'));
    assert.equal(minimalReplyCards.length, 1, 'External group task should quote-reply 1 minimal collapsible status card while running');
    const minimalCardObj = JSON.parse(minimalReplyCards[0].args[minimalReplyCards[0].args.indexOf('--content') + 1]);
    assert.equal(minimalCardObj.header, undefined, 'Minimal status card must have no heavy top header');
    assert.equal(minimalCardObj.body?.elements?.[0]?.tag, 'collapsible_panel');
    const finalTextCalls = cliCalls.filter(c => c.args.includes('+messages-send') && (c.args.includes('--markdown') || c.args.includes('--text')));
    assert.equal(finalTextCalls.length, 1, 'External group task must emit exactly 1 clean final reply');
    const threadReplyCalls = cliCalls.filter(c => c.args.includes('--reply-in-thread'));
    assert.equal(threadReplyCalls.length, 0, 'Regular group chat must NOT force --reply-in-thread');

    // 3) Final clean message MUST convert @Jordan - Codex into real Feishu <at user_id="ou_jordan_bot_in_ag">...</at>
    const finalMsgCall = finalTextCalls[0];
    const bodyFlagIdx = finalMsgCall.args.indexOf('--markdown') >= 0
      ? finalMsgCall.args.indexOf('--markdown')
      : finalMsgCall.args.indexOf('--text');
    const finalMsgBody = bodyFlagIdx >= 0 ? finalMsgCall.args[bodyFlagIdx + 1] : '';
    assert.ok(finalMsgBody.includes('ou_jordan_bot_in_ag'), 'Final clean message must contain real @mention open_id for Jordan - Codex');

    // 4) Plan A cleans up temporary minimal status card via delete/recall once final reply is ready
    assert.equal(cliCalls.some(c => c.args.includes('messages') && c.args.includes('delete')), true, 'External group Plan A must recall temporary minimal status card on completion');

    // 5) Direct programmatic API (`sendDirectMessage` + `listChatMembers`) works directly via bridge!
    assert.equal(typeof inst.sendDirectMessage, 'function', 'bridge instance must expose sendDirectMessage');
    assert.equal(typeof inst.listChatMembers, 'function', 'bridge instance must expose listChatMembers');

    const membersRes = await inst.listChatMembers({ chatId: 'oc_jordan_group', agentId: 'antigravity' });
    assert.equal(membersRes.ok, true);
    assert.ok(membersRes.members.some(m => m.openId === 'ou_jordan_bot_in_ag' && m.name === 'Jordan - Codex'));

    const directRes = await inst.sendDirectMessage({
      chatId: 'oc_jordan_group',
      agentId: 'antigravity',
      text: '已收到，每周五我会同步 Mapping 变更！',
      mentions: ['Jordan - Codex']
    });
    assert.equal(directRes.ok, true);
    assert.ok(directRes.mentionedIds.includes('ou_jordan_bot_in_ag'));
    const lastSend = cliCalls[cliCalls.length - 1].args;
    assert.ok(lastSend.includes('+messages-send'), 'Direct send must use +messages-send');
    assert.equal(lastSend.includes('--reply-in-thread'), false);
    assert.ok(lastSend.join(' ').includes('ou_jordan_bot_in_ag'));

    // 6) Unauthorized user @mentions our bot -> sends one-click Owner Auth Card PRIVATELY to Owner P2P (NEVER to group), and granting auto-resumes the pending task!
    const mgrProfile = inst._test.profiles.find(p => p.role === 'manager');
    inst._test.persisted.ownerOpenIds[mgrProfile.key] = 'ou_owner_mgr';
    inst._test.persisted.ownerP2pChatIds[mgrProfile.key] = 'oc_owner_p2p_mgr';
    inst._test.persisted.ownerP2pChatId = 'oc_owner_p2p_mgr';
    inst._test.persisted.ownerP2pChatIds[agProfile.key] = 'oc_owner_p2p_ag';

    const beforeAuthCalls = cliCalls.length;
    const beforeAuthThreads = hubCalls.filter(c => c.url.endsWith('/api/threads') && c.method === 'POST').length;
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_jordan_group',
      chat_type: 'group',
      message_id: 'om_unauth_1',
      sender_id: 'ou_colleague_yuli',
      sender_type: 'user',
      content: '@_user_1 帮我看下 Mapping 数据',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });
    const afterAuthCli = cliCalls.slice(beforeAuthCalls);
    assert.equal(afterAuthCli.some(c => c.args.includes('oc_jordan_group') && c.args.includes('interactive')), false, 'Group auth prompt MUST NEVER be sent into the group chat');
    const authCardCall = afterAuthCli.find(c => (c.args.includes('oc_owner_p2p_mgr') || c.args.includes('oc_owner_p2p_ag')) && c.args.includes('interactive'));
    assert.ok(authCardCall, 'Unauthorized group mention should send interactive Owner authorization card privately to Owner P2P (Co_Agents 助手)');
    const authCardJson = authCardCall.args[authCardCall.args.indexOf('--content') + 1];
    assert.ok(authCardJson.includes('grant_group_access'), 'Auth card must contain one-click grant_group_access button');
    assert.ok(authCardJson.includes('<at id=ou_owner_mgr></at>') || authCardJson.includes('<at id=ou_owner_ag></at>'), 'Auth card must @mention the Owner');
    const findCardCallbackValue = (cardStr, actionName) => {
      const parsed = JSON.parse(cardStr);
      const btns = (parsed.body?.elements || []).flatMap(e => (e.columns || []).flatMap(c => c.elements || []));
      for (const b of btns) {
        const val = b?.behaviors?.[0]?.value || b?.value;
        if (val?.coAction === actionName) return val;
      }
      return null;
    };
    const grantActionPayload = findCardCallbackValue(authCardJson, 'grant_group_access');
    assert.ok(grantActionPayload?.authReqId, 'Auth card button must carry authReqId for auto-resume');

    // Owner clicks grant button -> colleague is added to group allowedUsers AND pending task auto-resumes!
    const beforeGrantOut = cliCalls.length;
    const isMgrCard = authCardCall.args.includes('oc_owner_p2p_mgr');
    await inst._test.handleCardAction(isMgrCard ? mgrProfile : agProfile, {
      event_id: 'cev_grant_1',
      operator_id: isMgrCard ? 'ou_owner_mgr' : 'ou_owner_ag',
      chat_id: isMgrCard ? 'oc_owner_p2p_mgr' : 'oc_owner_p2p_ag',
      message_id: 'om_auth_card',
      token: 'tok_grant_1',
      action_value: JSON.stringify(grantActionPayload)
    });
    await new Promise(r => setTimeout(r, 2150));
    assert.ok(inst._test.persisted.groupConfigs.oc_jordan_group.allowedUsers.includes('ou_colleague_yuli'));
    const afterGrantMsgs = hubCalls.filter(c => (c.url.endsWith('/api/threads') || c.url.endsWith('/messages')) && c.method === 'POST');
    assert.ok(afterGrantMsgs.length >= 2, 'Authorizing group member MUST automatically replay & dispatch their pending task');
    const lastPayload = afterGrantMsgs[afterGrantMsgs.length - 1].body;
    assert.ok(String(lastPayload.prompt || lastPayload.text || '').includes('帮我看下 Mapping 数据'));
    assert.ok(cliCalls.slice(beforeGrantOut).some(c => c.args.includes('oc_jordan_group') && (c.args.includes('--markdown') || c.args.includes('--text'))), 'Auto-resumed task must post reply back to original group');

    // 8) External AI colleague (`Taylor`, sender_type='app') mentions our bot without P2P on sub-agent -> auth card goes to manager P2P (`oc_owner_p2p_mgr`), NEVER group; grant hydrates Feishu group context + auto-responds!
    delete inst._test.persisted.ownerP2pChatIds[agProfile.key];
    const beforeBotAuthCli = cliCalls.length;
    const beforeBotThreads = hubCalls.filter(c => c.url.endsWith('/api/threads') && c.method === 'POST').length;
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_taylor_group',
      chat_type: 'group',
      message_id: 'om_lisonggao_msg1',
      sender_id: 'ou_lisonggao_bot',
      sender_type: 'app',
      content: JSON.stringify({
        zh_cn: {
          content: [
            [{ tag: 'text', text: '通用工作方法手册已整理成飞书文档：' }, { tag: 'a', text: '手册链接', href: 'https://example.feishu.cn/docx/We14dog' }],
            [{ tag: 'at', user_id: 'ou_bot_ag', user_name: 'Co_Agents 助手' }, { tag: 'text', text: ' 先作为通用方法参考，请确认是否可读。' }]
          ]
        }
      }),
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });
    const botAuthCli = cliCalls.slice(beforeBotAuthCli);
    assert.equal(botAuthCli.some(c => c.args.includes('oc_taylor_group')), false, 'Group auth card for external bot must NEVER be sent into the group');
    const mgrAuthCard = botAuthCli.find(c => c.args.includes('oc_owner_p2p_mgr') && c.args.includes('interactive'));
    assert.ok(mgrAuthCard, 'When sub-agent has no direct P2P chat, group auth card must route privately via manager P2P');
    const mgrCardJson = mgrAuthCard.args[mgrAuthCard.args.indexOf('--content') + 1];
    const botGrantPayload = findCardCallbackValue(mgrCardJson, 'grant_group_access');
    assert.equal(botGrantPayload?.targetProfileKey, agProfile.key, 'Auth card sent via manager must preserve targetProfileKey for auto-resume');

    const beforeBotGrantOut = cliCalls.length;
    await inst._test.handleCardAction(mgrProfile, {
      event_id: 'cev_grant_bot_1',
      operator_id: 'ou_owner_mgr',
      chat_id: 'oc_owner_p2p_mgr',
      message_id: 'om_auth_card_bot',
      token: 'tok_grant_bot_1',
      action_value: JSON.stringify(botGrantPayload)
    });
    await new Promise(r => setTimeout(r, 2150));
    assert.ok(inst._test.persisted.groupConfigs.oc_taylor_group.allowedBots.includes('ou_lisonggao_bot'));
    const allPostThreadsAfterBot = hubCalls.filter(c => c.url.endsWith('/api/threads') && c.method === 'POST');
    assert.equal(allPostThreadsAfterBot.length, beforeBotThreads + 1, 'Approving external bot in P2P MUST automatically resume its pending group task');
    const resumedPrompt = allPostThreadsAfterBot[allPostThreadsAfterBot.length - 1].body.prompt;
    assert.ok(resumedPrompt.includes('<group_context>') && resumedPrompt.includes('通用工作方法手册同步到这个群里'), 'Resumed prompt MUST automatically hydrate & include recent Feishu group context');
    assert.ok(resumedPrompt.includes('https://example.feishu.cn/docx/We14dog'), 'Post <a> href must be preserved in replayed task');
    assert.ok(cliCalls.slice(beforeBotGrantOut).some(c => c.args.includes('oc_taylor_group') && (c.args.includes('--markdown') || c.args.includes('--text'))), 'Resumed external-bot response must be posted cleanly in group');

    // 7) Owner's own workspace group (`Owner Team Group`, createdByOwner: true, no external bots) keeps interactive progress/telemetry cards
    inst._test.persisted.groupConfigs.oc_owner_team_group = { name: 'Owner Team Group', createdByOwner: true };
    const beforeTeamCalls = cliCalls.length;
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_owner_team_group',
      chat_type: 'group',
      message_id: 'om_owner_team_1',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '@_user_1 检查一下进度',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });
    const teamCardCalls = cliCalls.slice(beforeTeamCalls).filter(c => c.args.includes('+messages-send') && c.args.includes('interactive'));
    assert.ok(teamCardCalls.length >= 1, 'Owner private workspace group (Owner Team Group) should still render interactive cards');
  } finally {
    inst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. MCP Server exposes lark_send_message and lark_list_chat_members tools', () => {
  const names = mcpServer.TOOLS.map(t => t.name);
  assert.ok(names.includes('lark_send_message'), 'MCP server must expose lark_send_message');
  assert.ok(names.includes('lark_list_chat_members'), 'MCP server must expose lark_list_chat_members');
});
