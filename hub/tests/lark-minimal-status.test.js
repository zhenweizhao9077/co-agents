'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const cards = require('../lark-cards');
const bridge = require('../lark-bridge');

test('1. humanizeLiveStep produces clean, leak-free Chinese headlines across all agent tools', () => {
  assert.equal(typeof cards.humanizeLiveStep, 'function', 'lark-cards must export humanizeLiveStep');

  assert.equal(cards.humanizeLiveStep(''), '执行中');
  assert.equal(cards.humanizeLiveStep('正在执行…'), '执行中');
  assert.equal(
    cards.humanizeLiveStep('Antigravity 请求权限批准：rm -rf /Users/demo/secret', { status: 'waiting' }),
    '等待确认处理中'
  );
  assert.equal(cards.humanizeLiveStep('Antigravity 正在生成回复…'), '正在整理答复');
  assert.equal(cards.humanizeLiveStep('Antigravity 正在思考中…'), '正在思考分析');
  assert.equal(cards.humanizeLiveStep('Antigravity 正在更新执行计划…'), '正在梳理执行步骤');

  // Clean Chinese focus/step labels should pass through cleanly
  assert.equal(cards.humanizeLiveStep('核对三大看板口径与脱敏边界'), '核对三大看板口径与脱敏边界');
  assert.equal(cards.humanizeLiveStep('正在执行 update_steps · 编写并验证三个看板分析 Skill 包'), '编写并验证三个看板分析 Skill 包');
  assert.equal(cards.humanizeLiveStep('正在执行 update_focus · 排查外部群静默原因'), '排查外部群静默原因');

  // Internal tool names & local paths must NEVER leak
  const readRes = cards.humanizeLiveStep('正在执行 read_file · /Users/demo/Desktop/Secret/config.json');
  assert.equal(readRes, '查阅相关资料');
  assert.equal(readRes.includes('/Users/'), false);

  const editRes = cards.humanizeLiveStep('正在执行 edit_file · File Data and dashboard/agent-skills-export/analyze.py');
  assert.equal(editRes, '整理并编写内容');

  const cnCmdRes = cards.humanizeLiveStep('正在执行 run_command · 用途：创建飞书云盘共享目录');
  assert.equal(cnCmdRes, '创建飞书云盘共享目录');

  const enCmdRes = cards.humanizeLiveStep('正在执行 run_command · 用途：Verify demo_board daily keys\npython3 /Users/demo/a.py');
  assert.equal(enCmdRes, '运行脚本与校验');
  assert.equal(enCmdRes.includes('/Users/'), false);

  const larkCmdRes = cards.humanizeLiveStep('正在执行 run_command · lark-cli drive +push --folder-token Lixu123');
  assert.equal(larkCmdRes, '处理飞书文档与消息');

  const dataCmdRes = cards.humanizeLiveStep('正在执行 run_command · bytedcli aeolus query-editor run');
  assert.equal(dataCmdRes, '查询并核对数据');

  assert.equal(cards.humanizeLiveStep('正在执行 exec_command'), '执行处理与校验');
  assert.equal(cards.humanizeLiveStep('正在执行 Bash'), '执行处理与校验');
  assert.equal(cards.humanizeLiveStep('正在执行 search_web · 小豆 AI 实测'), '检索相关信息');

  // Secret / ID stripping safety net
  const secretLeak = cards.humanizeLiveStep('检查 cli_demoappid0001 与 /Users/demo/Desktop/Co_Agents/hub');
  assert.equal(secretLeak.includes('cli_demoappid0001'), false);
  assert.equal(secretLeak.includes('/Users/'), false);
});

test('2. buildMinimalStatusCard creates a compact headerless Card 2.0 collapsible panel with zero internal noise', () => {
  assert.equal(typeof cards.buildMinimalStatusCard, 'function', 'lark-cards must export buildMinimalStatusCard');

  const card = cards.buildMinimalStatusCard({
    status: 'running',
    headline: '核对三大看板口径与脱敏边界',
    stepHistory: [
      { time: '17:16', label: '核对三大看板口径与脱敏边界' },
      { time: '17:18', label: '创建飞书云盘共享目录' }
    ],
    durationSec: 65
  });

  assert.equal(card.schema, '2.0');
  assert.equal(card.config?.update_multi, true);
  assert.equal(card.config?.width_mode, 'compact');
  assert.equal(card.header, undefined, 'Minimal status card MUST NOT render a heavy colored top header');
  assert.ok(Array.isArray(card.body?.elements) && card.body.elements.length === 1);

  const panel = card.body.elements[0];
  assert.equal(panel.tag, 'collapsible_panel');
  assert.equal(panel.expanded, false, 'Collapsible panel must default to collapsed single-line state');
  assert.equal(panel.header?.width, 'auto_when_fold');
  assert.equal(panel.header?.icon_position, 'follow_text');

  const titleText = panel.header?.title?.content || '';
  assert.ok(titleText.includes('核对三大看板口径与脱敏边界'));

  const serialized = JSON.stringify(card);
  assert.ok(serialized.includes('1m05s') || serialized.includes('65s'));
  assert.equal(serialized.includes('stop_thread'), false, 'External minimal card must not expose control buttons');
  assert.equal(serialized.includes('会话 ID'), false, 'External minimal card must not expose threadId');
  assert.equal(serialized.includes('分流依据'), false, 'External minimal card must not expose routing telemetry');
});

test('3. End-to-end external group Plan A: Typing reaction -> minimal collapsible card -> live patch -> recall & remove reaction -> 1 clean reply', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-minimal-'));
  const statePath = path.join(tmpDir, 'lark-state.json');
  const cliCalls = [];
  let seq = 0;

  const mockExecFile = (bin, args, opts, cb) => {
    cliCalls.push({ bin, args: [...args], env: opts?.env || {} });
    if (args.includes('chats') && args.includes('get')) {
      return cb(null, JSON.stringify({
        ok: true,
        data: { chat: { name: 'Alex, Taylor', description: '', chat_mode: 'group' } }
      }), '');
    }
    if (args.includes('+chat-messages-list') || args.includes('+chat-members-list')) {
      return cb(null, JSON.stringify({ ok: true, data: { items: [], users: [], bots: [] } }), '');
    }
    if (args.includes('reactions') && args.includes('create')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { reaction_id: `react_${seq}` } }), '');
    }
    if (args.includes('reactions') && args.includes('delete')) {
      return cb(null, JSON.stringify({ ok: true }), '');
    }
    if (args.includes('+messages-reply') || args.includes('+messages-send')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_msg_${seq}` } }), '');
    }
    if (args.includes('patch') || args.includes('delete')) {
      return cb(null, JSON.stringify({ ok: true }), '');
    }
    return cb(null, JSON.stringify({ ok: true }), '');
  };

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };

  let pollCount = 0;
  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/events')) return { ok: false, body: null };
    if (u.endsWith('/api/bootstrap')) return { ok: true, status: 200, json: async () => ({ threads: [], needsYou: [] }) };
    if (opts.method === 'POST' && u.endsWith('/api/threads')) {
      return { ok: true, status: 201, json: async () => ({ id: 'antigravity:conv-plan-a', dir: tmpDir }) };
    }
    if (u.includes('/api/threads/antigravity%3Aconv-plan-a')) {
      pollCount += 1;
      if (pollCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'antigravity:conv-plan-a',
            status: 'running',
            liveProgress: { label: '核对三大看板口径与脱敏边界' },
            messages: [{ from: 'me', text: '需求' }]
          })
        };
      }
      if (pollCount === 2) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'antigravity:conv-plan-a',
            status: 'running',
            liveProgress: { label: '正在执行 run_command · 用途：同步脱敏快照到飞书云盘' },
            messages: [{ from: 'me', text: '需求' }]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'antigravity:conv-plan-a',
          status: 'idle',
          messages: [
            { from: 'me', text: '需求' },
            { from: 'antigravity', text: '搞定了，@Taylor 三个看板 Skill 已放到飞书云盘。' }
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
    agents: [{ id: 'antigravity', name: 'Antigravity', sub: 'IDE', type: 'antigravity', enabled: true }]
  };

  const inst = bridge.startLarkBridge({
    config: cfg,
    hubPort: 3210,
    deps: {
      execFile: mockExecFile,
      spawn: mockSpawn,
      fetch: mockFetch,
      statePath,
      relayPath: path.join(tmpDir, 'none.json'),
      pollIntervalMs: 30,
      patchThrottleMs: 10
    }
  });

  try {
    const agProfile = inst._test.profiles.find(p => p.agentId === 'antigravity');
    inst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner_ag';

    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_songgao_ext',
      chat_type: 'group',
      message_id: 'om_user_req_1',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '@_user_1 给 @_user_2 装三个看板 skill',
      mentions: [
        { id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' },
        { id: 'ou_songgao', key: '@_user_2', name: 'Taylor' }
      ]
    });

    // 1) Immediately adds Typing reaction on original user message
    const reactAdd = cliCalls.find(c => c.args.includes('reactions') && c.args.includes('create'));
    assert.ok(reactAdd, 'Must add Typing reaction to user message immediately');
    assert.ok(reactAdd.args.join(' ').includes('om_user_req_1'));
    assert.ok(reactAdd.args.join(' ').includes('Typing'));

    // 2) Sends 1 minimal headerless collapsible status card via quote-reply (NOT --reply-in-thread)
    const statusCardSend = cliCalls.find(c => c.args.includes('+messages-reply') && c.args.includes('interactive'));
    assert.ok(statusCardSend, 'Must send minimal status card via quote-reply on original message');
    assert.equal(statusCardSend.args.includes('--reply-in-thread'), false, 'Regular group status card must stay in main timeline');
    const initCard = JSON.parse(statusCardSend.args[statusCardSend.args.indexOf('--content') + 1]);
    assert.equal(initCard.header, undefined, 'External status card must be headerless');
    assert.equal(initCard.body.elements[0].tag, 'collapsible_panel');

    // 3) Live-patches the status card with humanized steps while running
    const patchCalls = cliCalls.filter(c => c.args.includes('messages') && c.args.includes('patch'));
    assert.ok(patchCalls.length >= 1, 'Must patch minimal status card with live steps during execution');
    const patchedBodies = patchCalls.map(c => c.args[c.args.indexOf('--data') + 1]).join('\n');
    assert.ok(patchedBodies.includes('核对三大看板口径与脱敏边界'), 'Patched card must show humanized step label');
    assert.equal(patchedBodies.includes('/Users/'), false, 'Patched card must never leak local paths');

    // 4) On completion (Plan A): deletes Typing reaction, recalls temporary status card, sends 1 clean final markdown reply
    const reactDel = cliCalls.find(c => c.args.includes('reactions') && c.args.includes('delete'));
    assert.ok(reactDel, 'Must remove Typing reaction upon completion');
    assert.ok(reactDel.args.join(' ').includes('react_1'));

    const cardRecall = cliCalls.find(c => c.args.includes('messages') && c.args.includes('delete'));
    assert.ok(cardRecall, 'Plan A MUST recall temporary minimal status card upon completion');
    assert.ok(cardRecall.args.includes('--yes'), 'im.messages.delete MUST pass --yes for non-interactive lark-cli confirmation');
    assert.ok(cardRecall.args.join(' ').includes('om_msg_2'));

    const finalReplies = cliCalls.filter(c => c.args.includes('+messages-send') && (c.args.includes('--markdown') || c.args.includes('--text')));
    assert.equal(finalReplies.length, 1, 'Group must end up with exactly 1 clean final reply');
    assert.ok(finalReplies[0].args.join(' ').includes('ou_songgao'), 'Final reply must resolve real @Taylor mention');
  } finally {
    inst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. Fault tolerance: failed reaction permission or failed status-card recall degrades gracefully without losing final reply', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-fallback-'));
  const statePath = path.join(tmpDir, 'lark-state.json');
  const cliCalls = [];
  let seq = 0;

  const mockExecFile = (_bin, args, _opts, cb) => {
    cliCalls.push([...args]);
    if (args.includes('chats') && args.includes('get')) {
      return cb(null, JSON.stringify({ ok: true, data: { chat: { name: '外部群', chat_mode: 'group' } } }), '');
    }
    if (args.includes('+chat-messages-list') || args.includes('+chat-members-list')) {
      return cb(null, JSON.stringify({ ok: true, data: { items: [], users: [], bots: [] } }), '');
    }
    if (args.includes('reactions') && args.includes('create')) {
      return cb(new Error('missing reaction scope'), '', JSON.stringify({ ok: false, error: { code: 99991672 } }));
    }
    if (args.includes('messages') && args.includes('delete')) {
      return cb(new Error('recall failed'), '', JSON.stringify({ ok: false }));
    }
    if (args.includes('+messages-reply') || args.includes('+messages-send')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_fb_${seq}` } }), '');
    }
    return cb(null, JSON.stringify({ ok: true }), '');
  };

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/events')) return { ok: false, body: null };
    if (u.endsWith('/api/bootstrap')) return { ok: true, status: 200, json: async () => ({ threads: [], needsYou: [] }) };
    if (opts.method === 'POST' && u.endsWith('/api/threads')) {
      return { ok: true, status: 201, json: async () => ({ id: 'antigravity:conv-fb', dir: tmpDir }) };
    }
    if (u.includes('/api/threads/antigravity%3Aconv-fb')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'antigravity:conv-fb',
          status: 'idle',
          messages: [
            { from: 'me', text: '需求' },
            { from: 'antigravity', text: '结果已准备好。' }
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
    agents: [{ id: 'antigravity', name: 'Antigravity', sub: 'IDE', type: 'antigravity', enabled: true }]
  };

  const inst = bridge.startLarkBridge({
    config: cfg,
    hubPort: 3210,
    deps: {
      execFile: mockExecFile,
      spawn: mockSpawn,
      fetch: mockFetch,
      statePath,
      relayPath: path.join(tmpDir, 'none.json'),
      pollIntervalMs: 30,
      patchThrottleMs: 10
    }
  });

  try {
    const agProfile = inst._test.profiles.find(p => p.agentId === 'antigravity');
    inst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner_ag';

    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_ext_fb',
      chat_type: 'group',
      message_id: 'om_req_fb',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '@_user_1 测试降级',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });

    // Reaction failed -> should NOT call reactions delete with empty id
    assert.equal(cliCalls.some(args => args.includes('reactions') && args.includes('delete')), false);
    // Recall failed -> should patch status card to terminal '已完成' so it never stays stuck on '执行中'
    const patchCalls = cliCalls.filter(args => args.includes('messages') && args.includes('patch'));
    assert.ok(patchCalls.some(args => args.join(' ').includes('已完成')), 'Failed recall must patch status card to terminal state');
    // Final reply still delivered
    assert.ok(cliCalls.some(args => args.includes('+messages-send') && args.join(' ').includes('结果已准备好')));
  } finally {
    inst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Direct MCP sendDirectMessage immediately cleans up minimal status card & Typing reaction without duplicate reply', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-direct-clean-'));
  const statePath = path.join(tmpDir, 'lark-state.json');
  const cliCalls = [];
  let seq = 0;

  const mockExecFile = (_bin, args, _opts, cb) => {
    cliCalls.push([...args]);
    if (args.includes('chats') && args.includes('get')) {
      return cb(null, JSON.stringify({ ok: true, data: { chat: { name: '外部群', chat_mode: 'group' } } }), '');
    }
    if (args.includes('+chat-messages-list') || args.includes('+chat-members-list')) {
      return cb(null, JSON.stringify({ ok: true, data: { items: [], users: [], bots: [] } }), '');
    }
    if (args.includes('reactions') && args.includes('create')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { reaction_id: `react_dc_${seq}` } }), '');
    }
    if (args.includes('+messages-reply') || args.includes('+messages-send')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_dc_${seq}` } }), '');
    }
    return cb(null, JSON.stringify({ ok: true }), '');
  };

  const mockSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };

  let pollCount = 0;
  let bridgeInst = null;
  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/events')) return { ok: false, body: null };
    if (u.endsWith('/api/bootstrap')) return { ok: true, status: 200, json: async () => ({ threads: [], needsYou: [] }) };
    if (opts.method === 'POST' && u.endsWith('/api/threads')) {
      return { ok: true, status: 201, json: async () => ({ id: 'antigravity:conv-dc', dir: tmpDir }) };
    }
    if (u.includes('/api/threads/antigravity%3Aconv-dc')) {
      pollCount += 1;
      if (pollCount === 1) {
        // Simulate agent directly posting its reply via MCP lark_send_message while running
        await bridgeInst.sendDirectMessage({
          chatId: 'oc_ext_dc',
          agentId: 'antigravity',
          threadId: 'antigravity:conv-dc',
          text: '已直接发到群里的最终答案'
        });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'antigravity:conv-dc',
            status: 'idle',
            messages: [
              { from: 'me', text: '需求' },
              { from: 'antigravity', text: '已直接发到群里的最终答案' }
            ]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'antigravity:conv-dc',
          status: 'idle',
          messages: [
            { from: 'me', text: '需求' },
            { from: 'antigravity', text: '已直接发到群里的最终答案' }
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
    agents: [{ id: 'antigravity', name: 'Antigravity', sub: 'IDE', type: 'antigravity', enabled: true }]
  };

  bridgeInst = bridge.startLarkBridge({
    config: cfg,
    hubPort: 3210,
    deps: {
      execFile: mockExecFile,
      spawn: mockSpawn,
      fetch: mockFetch,
      statePath,
      relayPath: path.join(tmpDir, 'none.json'),
      pollIntervalMs: 30,
      patchThrottleMs: 10
    }
  });

  try {
    const agProfile = bridgeInst._test.profiles.find(p => p.agentId === 'antigravity');
    bridgeInst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner_ag';

    await bridgeInst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_ext_dc',
      chat_type: 'group',
      message_id: 'om_req_dc',
      sender_id: 'ou_owner_ag',
      sender_type: 'user',
      content: '@_user_1 直接回群里',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });

    // Must clean up both Typing reaction AND temporary minimal card, and send only 1正文!
    assert.ok(cliCalls.some(args => args.includes('reactions') && args.includes('delete')), 'Must remove Typing reaction when agent sent direct reply');
    assert.ok(cliCalls.some(args => args.includes('messages') && args.includes('delete')), 'Must recall temporary minimal status card when agent sent direct reply');
    const textSends = cliCalls.filter(args => args.includes('+messages-send') && (args.includes('--markdown') || args.includes('--text')));
    assert.equal(textSends.length, 1, 'Must NOT duplicate final message after sendDirectMessage');
  } finally {
    bridgeInst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
