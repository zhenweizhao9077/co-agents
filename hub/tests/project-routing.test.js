'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const router = require('../project-router');
const cards = require('../lark-cards');
const bridge = require('../lark-bridge');

function assertValidCard20(card, label = 'card') {
  assert.equal(card.schema, '2.0', `${label} must be schema 2.0`);
  assert.equal(card.config?.update_multi, true, `${label} must set update_multi: true`);
  assert.ok(card.header?.title?.content, `${label} must have header title`);
  assert.ok(Array.isArray(card.body?.elements) && card.body.elements.length > 0, `${label} must have body elements`);
  assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') < 28000, `${label} must stay under 30KB`);
  for (const el of card.body.elements) {
    if (el.tag === 'column_set') {
      assert.ok(Array.isArray(el.columns), `${label} column_set must have columns`);
      for (const col of el.columns) assert.equal(col.tag, 'column');
    }
  }
}

function makeFixtureDiscovery(rootDir) {
  const dirs = {
    coAgents: path.join(rootDir, 'Co_Agents'),
    interview: path.join(rootDir, 'Interview'),
    mapping: path.join(rootDir, 'Mapping'),
    dashboard: path.join(rootDir, 'Data and dashboard'),
    data: path.join(rootDir, '数据')
  };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

  return {
    dirs,
    deps: {
      readAntigravityProjects: () => [
        {
          projectId: 'ag-proj-coagents',
          name: 'Co_Agents',
          dirs: [dirs.coAgents],
          recentTitles: ['飞书智能体跨项目指令分流改造', 'Orca 多 Agent 架构'],
          lastActiveAt: 5000
        },
        {
          projectId: 'ag-proj-interview',
          name: 'Interview',
          dirs: [dirs.interview],
          recentTitles: ['查询“约面skill”群中关于数据需求的讨论', 'Skill Test Acceptance Report Review'],
          lastActiveAt: 4900
        },
        {
          projectId: 'ag-proj-mapping',
          name: 'Mapping',
          dirs: [dirs.mapping],
          recentTitles: ['Mapping 灰度用户反馈整合', 'Mapping Skill 链路人才库搜索调研'],
          lastActiveAt: 4800
        },
        {
          projectId: 'ag-proj-dashboard',
          name: 'Data and dashboard',
          dirs: [dirs.dashboard],
          recentTitles: ['Skill Kanban Discrepancy Analysis', '看板关联Session ID更新'],
          lastActiveAt: 4700
        },
        {
          projectId: 'ag-proj-data',
          name: '数据',
          dirs: [dirs.data],
          recentTitles: ['Hive SQL 取数分析'],
          lastActiveAt: 4600
        }
      ],
      readCodexProjects: () => [
        { projectId: 'cx-proj-interview', name: 'Interview', dirs: [dirs.interview], recentTitles: [], lastActiveAt: 4900 },
        { projectId: 'cx-proj-mapping', name: 'Mapping', dirs: [dirs.mapping], recentTitles: [], lastActiveAt: 4800 }
      ],
      readDshWorkspaces: () => [
        { workspaceId: 'dsh-ws-interview', title: 'Interview', dir: dirs.interview, lastActiveAt: 4900 }
      ],
      extractWorkspaceDocHints: dir => {
        if (dir === dirs.interview) return ['ha-acceptance'];
        if (dir === dirs.mapping) return ['领英供应商评测'];
        return [];
      }
    }
  };
}

test('1. Project Router: multi-agent discovery & core routing matrix (约面skill群 -> Interview, cross-project, generic guard)', () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-proj-router-')));
  const { dirs, deps } = makeFixtureDiscovery(tmpDir);
  const cfg = {
    defaultWorkspace: dirs.coAgents,
    agents: [
      { id: 'antigravity', type: 'antigravity', enabled: true },
      { id: 'codex-personal', type: 'codex', enabled: true },
      { id: 'dsh', type: 'dsh', enabled: true }
    ]
  };

  const projects = router.discoverProjects({ config: cfg, deps });
  assert.equal(projects.length, 5);
  const interviewProj = projects.find(p => p.name === 'Interview');
  assert.ok(interviewProj);
  assert.equal(interviewProj.agentRefs.antigravity.projectId, 'ag-proj-interview');
  assert.equal(interviewProj.agentRefs['codex-personal'].projectId, 'cx-proj-interview');
  assert.equal(interviewProj.agentRefs.dsh.workspaceId, 'dsh-ws-interview');

  // Case A: Dedicated Feishu group "约面skill" + generic prompt "总结一下数据反馈" -> Interview (NOT "数据"!)
  const r1 = router.routeMessageToProject({
    text: '总结一下数据反馈',
    chatType: 'group',
    chatName: '约面skill',
    agentId: 'antigravity',
    projects,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r1.decision, 'routed');
  assert.equal(r1.projectName, 'Interview');
  assert.equal(r1.dir, dirs.interview);
  assert.equal(r1.antigravityProjectId, 'ag-proj-interview');
  assert.equal(r1.source, 'group_name');

  // Case B: Explicit directive inside "约面skill" group overrides to Mapping & strips prefix
  const r2 = router.routeMessageToProject({
    text: '#mapping 查一下昨天撞库异常',
    chatType: 'group',
    chatName: '约面skill',
    agentId: 'antigravity',
    projects,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r2.decision, 'routed');
  assert.equal(r2.projectName, 'Mapping');
  assert.equal(r2.antigravityProjectId, 'ag-proj-mapping');
  assert.equal(r2.cleanedPrompt, '查一下昨天撞库异常');
  assert.equal(r2.forceNewThread, true);

  // Case C: Natural language explicit directive ("帮我在 interview 项目里...")
  const r3 = router.routeMessageToProject({
    text: '帮我在 interview 项目里总结一下数据反馈',
    chatType: 'group',
    chatName: 'Zhenwei的牛马们',
    agentId: 'codex-personal',
    projects,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r3.decision, 'routed');
  assert.equal(r3.projectName, 'Interview');
  assert.equal(r3.confidence, 'explicit');

  // Case D: General prompt in P2P ("帮我总结一下今天的进展") must NOT misfire
  const r4 = router.routeMessageToProject({
    text: '帮我总结一下今天的进展',
    chatType: 'p2p',
    agentId: 'antigravity',
    projects,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r4.decision, 'default');

  // Case E: Custom alias learned dynamically
  const withCustomAlias = router.discoverProjects({
    config: cfg,
    customAliases: { interview: ['候选人邀约'] },
    deps
  });
  const r5 = router.routeMessageToProject({
    text: '帮我统计本周候选人邀约的转化率',
    chatType: 'p2p',
    agentId: 'antigravity',
    projects: withCustomAlias,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r5.decision, 'routed');
  assert.equal(r5.projectName, 'Interview');

  // Case F: Weak deictic prompt ("看下这个需求") + quoted Mapping requirement -> routes to Mapping (`quoted_context`)
  const r6 = router.routeMessageToProject({
    text: '看下这个需求',
    quotedText: '12月11日 Mapping 周更：撞库脱敏方案已对齐，内部人才库搜库规则待评审。',
    chatType: 'group',
    chatName: 'Jordan, Alex',
    agentId: 'antigravity',
    projects,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r6.decision, 'routed');
  assert.equal(r6.projectName, 'Mapping');
  assert.equal(r6.source, 'quoted_context');

  // Case G: Weak prompt + recentGroupMessages (newest message mentions Mapping, older mentions Co_Agents) -> recency wins!
  const r7 = router.routeMessageToProject({
    text: '看下这个需求',
    recentGroupMessages: [
      '昨天刚改完 Co_Agents 飞书桥接稳定性',
      'Mapping 周更 2026-12-11：人才寻访撞库与数据驻留规则更新'
    ],
    groupContextText: '昨天刚改完 Co_Agents 飞书桥接稳定性 Mapping 周更 2026-12-11：人才寻访撞库与数据驻留规则更新',
    chatType: 'group',
    chatName: 'Jordan, Alex',
    agentId: 'antigravity',
    projects,
    defaultWorkspace: dirs.coAgents
  });
  assert.equal(r7.decision, 'routed');
  assert.equal(r7.projectName, 'Mapping');
  assert.equal(r7.source, 'group_context');
});

test('2. Card 2.0 Factory: project progress badge, disambiguation card & project catalog card are schema-valid', () => {
  const prog = cards.buildProgressCard({
    agentName: 'Antigravity',
    agentSub: 'IDE',
    status: 'running',
    prompt: '总结一下数据反馈',
    liveStep: '正在分析群聊数据需求',
    threadId: 'antigravity:conv-1',
    projectName: 'Interview',
    projectDir: '/Users/demo/Desktop/Interview',
    routeReason: '群名「约面skill」匹配项目「Interview」',
    switchPickId: 'pick_demo_1',
    webUrl: 'http://127.0.0.1:3210/?thread=antigravity%3Aconv-1'
  });
  assertValidCard20(prog, 'progress-with-project');
  const progJson = JSON.stringify(prog);
  assert.ok(progJson.includes('Interview'));
  assert.ok(progJson.includes('open_project_picker'));

  const pickCard = cards.buildProjectDisambiguationCard({
    agentName: 'Antigravity',
    prompt: '帮我看一下看板数据',
    reason: '同时匹配多个项目',
    pickId: 'pick_123',
    isGroup: true,
    candidates: [
      { key: 'interview', name: 'Interview', dir: '/tmp/Interview', matchedTerms: ['约面'] },
      { key: 'mapping', name: 'Mapping', dir: '/tmp/Mapping', matchedTerms: ['寻访'] }
    ]
  });
  assertValidCard20(pickCard, 'project-disambiguation');
  assert.ok(JSON.stringify(pickCard).includes('pick_project'));

  const resolvedPick = cards.buildProjectDisambiguationCard({
    agentName: 'Antigravity',
    prompt: '帮我看一下看板数据',
    resolved: true,
    resolvedProjectName: 'Interview'
  });
  assertValidCard20(resolvedPick, 'project-disambiguation-resolved');
  assert.equal(resolvedPick.header.template, 'green');

  const catalog = cards.buildProjectsCatalogCard({
    projects: [
      { name: 'Interview', dir: '/tmp/Interview', aliases: ['Interview', '约面'], agentRefs: { antigravity: { projectId: 'ag-1' } } }
    ],
    groupBindingLabel: '自动识别本群归属 → Interview',
    chatName: '约面skill'
  });
  assertValidCard20(catalog, 'projects-catalog');
});

test('3. End-to-end Mocked Lark Bridge: 约面skill群 auto-fetches group name -> creates new Antigravity Interview thread, P2P switches projects cleanly, and card pick works', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-route-e2e-')));
  const statePath = path.join(tmpDir, 'lark-state.json');
  const { dirs, deps: discoveryDeps } = makeFixtureDiscovery(tmpDir);

  const cliCalls = [];
  const hubCalls = [];
  let createdSeq = 0;

  const mockExecFile = (_bin, args, _opts, cb) => {
    cliCalls.push(args);
    if (args.includes('whoami')) {
      return cb(null, JSON.stringify({ appId: 'cli_ag', onBehalfOf: { openId: 'ou_owner' } }), '');
    }
    const chatApiArg = args.find(a => typeof a === 'string' && a.startsWith('/open-apis/im/v1/chats/'));
    if (chatApiArg) {
      const cid = chatApiArg.split('/').pop();
      const nameMap = {
        oc_interview_group: '约面skill',
        oc_general_group: 'Zhenwei的牛马们'
      };
      return cb(null, JSON.stringify({
        ok: true,
        data: { chat_id: cid, name: nameMap[cid] || '测试群', description: '', chat_mode: 'group' }
      }), '');
    }
    if (args.includes('+messages-send') || args.includes('+messages-reply')) {
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_card_${cliCalls.length}` } }), '');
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
    const body = opts.body ? JSON.parse(opts.body) : null;
    hubCalls.push({ url, method: opts.method || 'GET', body });
    if (url.endsWith('/api/events')) return { ok: false, body: null };
    if (url.endsWith('/api/bootstrap')) return { ok: true, status: 200, json: async () => ({ threads: [], needsYou: [] }) };
    if (opts.method === 'POST' && url.endsWith('/api/threads')) {
      createdSeq += 1;
      const tid = `antigravity:conv-${createdSeq}`;
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: tid, dir: body.dir, projectId: body.projectId, projectName: body.projectName })
      };
    }
    if (opts.method === 'POST' && url.endsWith('/messages')) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (url.includes('/api/threads/antigravity%3Aconv-')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'antigravity:conv-1',
          status: 'idle',
          messages: [
            { from: 'me', text: '任务' },
            { from: 'antigravity', text: '已完成数据反馈总结！' }
          ]
        })
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const cfg = {
    defaultWorkspace: dirs.coAgents,
    lark: {
      enabled: true,
      ownerOpenId: 'ou_owner',
      agentProfiles: {
        antigravity: {
          profile: 'co-antigravity',
          appId: 'cli_ag',
          botOpenId: 'ou_bot_ag',
          botName: 'Antigravity（AG）',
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
      relayPath: path.join(tmpDir, 'none.json'),
      projectDiscovery: discoveryDeps
    }
  });

  try {
    const agProfile = inst._test.profiles.find(p => p.agentId === 'antigravity');
    inst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner';

    // A) Group message in brand-new "约面skill" group (ZERO manual /dir config!)
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_interview_group',
      chat_type: 'group',
      message_id: 'om_interview_1',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '@_user_1 总结一下数据反馈',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Antigravity（AG）' }]
    });

    const createCalls1 = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads'));
    assert.equal(createCalls1.length, 1, 'Should create 1 new thread in Interview project');
    assert.equal(createCalls1[0].body.dir, dirs.interview);
    assert.equal(createCalls1[0].body.projectId, 'ag-proj-interview');
    assert.equal(createCalls1[0].body.projectName, 'Interview');
    assert.ok(createCalls1[0].body.prompt.includes('chat_name="约面skill"'), 'Prompt should carry Feishu group origin metadata');

    // External group (约面skill) suppresses intermediate telemetry cards and sends 1 clean direct reply
    const groupCards = cliCalls.filter(a => a.includes('oc_interview_group') && a.includes('interactive'));
    assert.equal(groupCards.length, 0, 'External group should NOT emit interactive progress/telemetry cards');
    const groupCleanReply = cliCalls.find(a => a.includes('oc_interview_group') && (a.includes('--markdown') || a.includes('--text')));
    assert.ok(groupCleanReply, 'External group should receive 1 clean markdown/text reply');

    // B) P2P cross-project switching:
    //    1st P2P message -> Interview (creates conv-2) AND renders routed Interview card in Owner P2P
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_p2p_1',
      chat_type: 'p2p',
      message_id: 'om_p2p_1',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '帮我整理约面skill的数据反馈'
    });
    const afterP2p1 = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads'));
    assert.equal(afterP2p1.length, 2);
    assert.equal(afterP2p1[1].body.projectId, 'ag-proj-interview');
    const p2pCards = cliCalls.filter(a => a.includes('oc_p2p_1') && a.includes('interactive'));
    assert.ok(p2pCards.some(a => a.join(' ').includes('Interview')), 'Owner P2P progress card must show routed Interview project');

    //    2nd P2P message -> generic follow-up ("把上面精简到200字") -> RESUMES conv-2 (does NOT create new thread!)
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_p2p_1',
      chat_type: 'p2p',
      message_id: 'om_p2p_2',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '把上面第2条精简到200字以内'
    });
    const resumeCalls = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads/antigravity%3Aconv-2/messages'));
    assert.equal(resumeCalls.length, 1, 'Follow-up without project switch should resume existing Interview thread');

    //    3rd P2P message -> switches to Mapping -> CREATES NEW thread in Mapping (conv-3)!
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_p2p_1',
      chat_type: 'p2p',
      message_id: 'om_p2p_3',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '帮我优化一下 Mapping 人才寻访撞库链路'
    });
    const afterP2p3 = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads'));
    assert.equal(afterP2p3.length, 3, 'Switching to Mapping in P2P must create a fresh thread in Mapping project');
    assert.equal(afterP2p3[2].body.dir, dirs.mapping);
    assert.equal(afterP2p3[2].body.projectId, 'ag-proj-mapping');

    // C) Slash commands: /project-alias + /route + /projects
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_p2p_1',
      chat_type: 'p2p',
      message_id: 'om_cmd_alias',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '/project-alias Interview 候选人约面群,排期表'
    });
    assert.ok(inst.getProjectAliases().interview.includes('排期表'));

    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_p2p_1',
      chat_type: 'p2p',
      message_id: 'om_cmd_route',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '/route 检查排期表最新状态'
    });
    const routeReply = cliCalls[cliCalls.length - 1].join(' ');
    assert.ok(routeReply.includes('Interview'), '/route output should reflect newly added alias -> Interview');

    // D) Card action: pick_project with bindGroup=true updates group config & dispatches new thread
    const pickId = Array.from(inst._test.pendingProjectPicks.keys())[0];
    assert.ok(pickId, 'Should have stored switchPickId context');
    await inst._test.handleCardAction(agProfile, {
      event_id: 'cev_pick_1',
      operator_id: 'ou_owner',
      chat_id: 'oc_interview_group',
      message_id: 'om_card_pick',
      token: 'tok_pick_1',
      action_value: JSON.stringify({
        coAction: 'pick_project',
        pickId,
        projectKey: 'data-and-dashboard',
        projectDir: dirs.dashboard,
        bindGroup: true
      })
    });
    // Allow async void dispatchToAgent inside card action to invoke POST /api/threads
    await new Promise(r => setTimeout(r, 80));
    assert.equal(inst._test.persisted.groupConfigs.oc_interview_group.projectLock, 'manual');
    assert.equal(inst._test.persisted.groupConfigs.oc_interview_group.projectName, 'Data and dashboard');
    const afterCardPick = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads'));
    assert.ok(afterCardPick.some(c => c.body.projectId === 'ag-proj-dashboard'), 'Card pick should create thread in selected project');
  } finally {
    inst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. Quoted message & cold-start Feishu group context route weak trigger ("看下这个需求") to Mapping instead of Co_Agents', async () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-lark-quote-route-')));
  const { dirs, deps } = makeFixtureDiscovery(tmpDir);
  const statePath = path.join(tmpDir, 'lark-state.json');
  const hubCalls = [];
  let seq = 0;

  const mockExecFile = (_bin, args, _opts, cb) => {
    if (args.includes('whoami')) return cb(null, JSON.stringify({ appId: 'cli_ag', onBehalfOf: { openId: 'ou_owner' } }), '');
    if (args.includes('/open-apis/bot/v3/info')) return cb(null, JSON.stringify({ ok: true, data: { open_id: 'ou_bot_ag', app_name: 'Co_Agents 助手' } }), '');
    if (args.some(a => typeof a === 'string' && a.startsWith('/open-apis/im/v1/chats/'))) {
      return cb(null, JSON.stringify({ ok: true, data: { chat_id: 'oc_jordan_group', name: 'Jordan, Alex', chat_mode: 'group' } }), '');
    }
    if (args.includes('+messages-mget')) {
      return cb(null, JSON.stringify({
        ok: true,
        data: {
          messages: [{
            message_id: 'om_mapping_update',
            chat_id: 'oc_jordan_group',
            msg_type: 'interactive',
            content: '<card>\n12 月 11 日 Mapping 周更已核对，撞库脱敏与内部人才库搜库规则待验证。\n</card>',
            sender: { id: 'cli_yuli_app', open_bot_id: 'ou_jordan_bot', sender_type: 'app', name: 'Jordan - Codex' }
          }]
        }
      }), '');
    }
    if (args.includes('+chat-messages-list')) {
      if (args.includes('oc_cold_start_group')) {
        return cb(null, JSON.stringify({
          ok: true,
          data: {
            messages: [{
              message_id: 'om_cold_1',
              chat_id: 'oc_cold_start_group',
              msg_type: 'text',
              content: '本周 Mapping 人才寻访撞库指标异常，麻烦评估一下。',
              sender: { id: 'cli_yuli_app', open_bot_id: 'ou_jordan_bot', sender_type: 'app', name: 'Jordan - Codex' }
            }]
          }
        }), '');
      }
      return cb(null, JSON.stringify({ ok: true, data: { messages: [] } }), '');
    }
    if (args.includes('+messages-send') || args.includes('+messages-reply')) {
      seq += 1;
      return cb(null, JSON.stringify({ ok: true, data: { message_id: `om_out_${seq}` } }), '');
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
    const body = opts.body ? JSON.parse(opts.body) : null;
    hubCalls.push({ method: opts.method || 'GET', url, body });
    if (url.endsWith('/api/events')) return { ok: false, body: null };
    if (url.endsWith('/api/bootstrap')) return { ok: true, status: 200, json: async () => ({ threads: [], needsYou: [] }) };
    if (opts.method === 'POST' && url.endsWith('/api/threads')) {
      return { ok: true, status: 201, json: async () => ({ id: 'antigravity:conv-mapped-1', dir: body.dir }) };
    }
    if (url.includes('/api/threads/antigravity%3Aconv-mapped-1')) {
      return { ok: true, status: 200, json: async () => ({ id: 'antigravity:conv-mapped-1', status: 'idle', messages: [{ from: 'antigravity', text: '已核对 Mapping 更新。' }] }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const inst = bridge.startLarkBridge({
    config: {
      defaultWorkspace: dirs.coAgents,
      lark: {
        enabled: true,
        ownerOpenId: 'ou_owner',
        agentProfiles: { antigravity: { profile: 'co-antigravity', botOpenId: 'ou_bot_ag', botName: 'Co_Agents 助手', mentionMode: 'ambient' } }
      },
      agents: [{ id: 'antigravity', name: 'Antigravity', type: 'antigravity', enabled: true }]
    },
    hubPort: 3210,
    deps: { execFile: mockExecFile, spawn: mockSpawn, fetch: mockFetch, statePath, relayPath: path.join(tmpDir, 'none.json'), projectDiscovery: deps }
  });

  try {
    const agProfile = inst._test.profiles.find(p => p.agentId === 'antigravity');
    inst._test.persisted.ownerOpenIds[agProfile.key] = 'ou_owner';
    inst._test.persisted.groupConfigs.oc_jordan_group = {
      name: 'Jordan, Alex', chatName: 'Jordan, Alex', allowedBots: ['ou_jordan_bot'], metaFetchedAt: Date.now()
    };
    inst._test.persisted.groupConfigs.oc_cold_start_group = {
      name: '技术对接群', chatName: '技术对接群', allowedBots: ['ou_jordan_bot'], metaFetchedAt: Date.now()
    };
    // Simulate previous default_workspace binding to Co_Agents in oc_jordan_group
    inst._test.persisted.threadBindings['chat:oc_jordan_group:antigravity'] = {
      threadId: 'antigravity:old-coagents',
      agentId: 'antigravity',
      projectDir: dirs.coAgents,
      projectName: 'Co_Agents'
    };

    // Case 1: Owner quotes YuLi's Mapping card and only writes "@Co_Agents 助手 看下这个需求" -> MUST route to Mapping & start new Mapping thread!
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_jordan_group',
      chat_type: 'group',
      message_id: 'om_weak_quote_1',
      reply_to: 'om_mapping_update',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '@_user_1 看下这个需求',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });

    const creates = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads'));
    assert.equal(creates.length, 1, 'Weak quote command pointing to Mapping must open a fresh Mapping thread instead of resuming Co_Agents');
    assert.equal(creates[0].body.dir, dirs.mapping);
    assert.equal(creates[0].body.projectId, 'ag-proj-mapping');
    assert.ok(creates[0].body.prompt.includes('Mapping 周更已核对'), 'Prompt must inject fetched <quoted_message> requirement');

    // Case 2: Cold-start group (empty in-memory history, no reply_to) -> hydrates +chat-messages-list and routes to Mapping!
    await inst._test.handleIncomingMessage(agProfile, {
      type: 'im.message.receive_v1',
      chat_id: 'oc_cold_start_group',
      chat_type: 'group',
      message_id: 'om_weak_cold_1',
      sender_id: 'ou_owner',
      sender_type: 'user',
      content: '@_user_1 看下这个需求',
      mentions: [{ id: 'ou_bot_ag', key: '@_user_1', name: 'Co_Agents 助手' }]
    });

    const creates2 = hubCalls.filter(c => c.method === 'POST' && c.url.endsWith('/api/threads'));
    assert.equal(creates2.length, 2, 'Cold-start hydrated group context must route to Mapping');
    assert.equal(creates2[1].body.dir, dirs.mapping);
    assert.ok(creates2[1].body.prompt.includes('<group_context>') && creates2[1].body.prompt.includes('Mapping 人才寻访撞库指标异常'));
  } finally {
    inst.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Dec 14 12:14 Live Routing Regressions: separator normalization (Talent Leads / talent_mapping), possessive "我们的...项目会话", Feishu @bot title decontamination & anti-hijack against casual "取数"/"工作台"', () => {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'co-proj-dec14-')));
  try {
    const dirs = {
      coAgents: path.join(tmpDir, 'Co_Agents'),
      mapping: path.join(tmpDir, 'Mapping'),
      talentLeads: path.join(tmpDir, 'Talent_Leads'),
      data: path.join(tmpDir, '数据'),
      anotherHa: path.join(tmpDir, 'Another HA')
    };
    for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

    // Simulate LaunchAgent TCC environment (extractWorkspaceDocHints -> []) AND polluted @主助手 history titles!
    const deps = {
      readAntigravityProjects: () => [
        {
          projectId: 'ag-proj-mapping',
          name: 'Mapping',
          dirs: [dirs.mapping],
          recentTitles: ['Open AI Mapping Project Continuation', 'Anthropic Mapping Prompt Generation'],
          lastActiveAt: 5000
        },
        {
          projectId: 'ag-proj-talentleads',
          name: 'Talent_Leads',
          dirs: [dirs.talentLeads],
          recentTitles: ['线索运营平台迭代计划', '人才运营平台项目上下文接续'],
          lastActiveAt: 4900
        },
        {
          projectId: 'ag-proj-data',
          name: '数据',
          dirs: [dirs.data],
          recentTitles: [
            '@Co_Agents 助手 我查看了之前整理的需求反馈，里面相当一部分是平台已支持但因为操作原因误以为不支',
            'Hive SQL 看板数据核对'
          ],
          lastActiveAt: 4950
        },
        {
          projectId: 'default-cli-project',
          name: 'CLI Project',
          dirs: [dirs.anotherHa],
          recentTitles: [
            '@Co_Agents 助手 校招团队使用线索运营平台需求对齐台账整理'
          ],
          lastActiveAt: 4800
        },
        {
          projectId: 'ag-proj-coagents',
          name: 'Co_Agents',
          dirs: [dirs.coAgents],
          recentTitles: ['飞书智能体审批策略无效原因'],
          lastActiveAt: 5100
        }
      ],
      readCodexProjects: () => [],
      readDshWorkspaces: () => [],
      extractWorkspaceDocHints: () => []
    };

    const projects = router.discoverProjects({
      config: {
        defaultWorkspace: dirs.coAgents,
        agents: [{ id: 'antigravity', type: 'antigravity', enabled: true }]
      },
      deps,
      force: true
    });

    const noisyGroupMsgs = [
      'Agent 未返回文本结果（可能执行中断或无输出），请点击下方工作台查看完整日志。',
      '我回读校验过：K 列 R01–R23 无空值。这张作为唯一最新版给主助手取数；K 列只做只读追溯，后续结论等振威确认。'
    ];

    // 5a. Exact Dec 14 12:14 user message ("在我们的Talent Leads项目会话中...") MUST route to Talent_Leads (NEVER hijacked by "数据"!)
    const r1 = router.routeMessageToProject({
      text: '我查看了之前整理的需求反馈，里面相当一部分是平台已支持但因为操作原因误以为不支持的需求，这部分在我们的Talent Leads项目会话中已经做了核实和标注。请你确认范围后给Morgan一个回执，让他在相应的文档或后续沟通中将这部分单独标注出来并给到正确的操作方式（操作手册也已更新）',
      chatType: 'group',
      chatName: '校招团队使用线索运营平台需求对齐',
      recentGroupMessages: noisyGroupMsgs,
      groupContextText: noisyGroupMsgs.join(' '),
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r1.decision, 'routed');
    assert.equal(r1.projectName, 'Talent_Leads', `Expected Talent_Leads, got ${r1.projectName} (${r1.reason})`);

    // 5b. Snake-case "talent_mapping" (both explicit possessive & natural prompt) MUST route to Mapping!
    const r2 = router.routeMessageToProject({
      text: '这部分在我们的 talent_mapping 项目会话里已经做了核实，帮我确认一下范围',
      chatType: 'group',
      chatName: '校招团队使用线索运营平台需求对齐',
      recentGroupMessages: noisyGroupMsgs,
      groupContextText: noisyGroupMsgs.join(' '),
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r2.decision, 'routed');
    assert.equal(r2.projectName, 'Mapping', `Expected Mapping for explicit talent_mapping, got ${r2.projectName}`);

    const r3 = router.routeMessageToProject({
      text: '帮我看一下 talent_mapping 最新的评测进度',
      chatType: 'group',
      chatName: '技术讨论群',
      recentGroupMessages: noisyGroupMsgs,
      groupContextText: noisyGroupMsgs.join(' '),
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r3.decision, 'routed');
    assert.equal(r3.projectName, 'Mapping', `Expected Mapping for snake_case talent_mapping prompt, got ${r3.projectName}`);

    // 5c. Generic prompt inside "校招团队使用线索运营平台需求对齐" (even with docHints=[] and polluted CLI Project history) -> Talent_Leads!
    const r4 = router.routeMessageToProject({
      text: '帮我核对一下表格里的 R01 到 R23',
      chatType: 'group',
      chatName: '校招团队使用线索运营平台需求对齐',
      recentGroupMessages: noisyGroupMsgs,
      groupContextText: noisyGroupMsgs.join(' '),
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r4.decision, 'routed');
    assert.equal(r4.projectName, 'Talent_Leads');
    assert.equal(r4.source, 'group_name');

    // 5d. Casual chatter "给主助手取数" + bot fallback "请点击下方工作台查看完整日志" in a generic group MUST NOT hijack to 数据 or Co_Agents!
    const r5 = router.routeMessageToProject({
      text: '帮我看一下上面这段话有没有遗漏',
      chatType: 'group',
      chatName: 'Morgan, Alex',
      recentGroupMessages: noisyGroupMsgs,
      groupContextText: noisyGroupMsgs.join(' '),
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r5.decision, 'default', `Casual "取数"/"工作台" in group chatter must not hijack routing, got ${r5.projectName} (${r5.reason})`);

    // 5e. Negated Mapping mention ("校招团队的使用诉求仅是线索运营平台，不涉及mapping") MUST route to Talent_Leads, NEVER Mapping!
    const r6 = router.routeMessageToProject({
      text: '校招团队的使用诉求仅是线索运营平台，不涉及mapping，帮我梳理一下一期需求范围',
      chatType: 'p2p',
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r6.decision, 'routed');
    assert.equal(r6.projectName, 'Talent_Leads', `Negated "不涉及mapping" must route to Talent_Leads, got ${r6.projectName} (${r6.reason})`);

    const r6OnlyNeg = router.routeMessageToProject({
      text: '校招团队的导入诉求不涉及 mapping，帮我看下怎么配权限',
      chatType: 'p2p',
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.notEqual(r6OnlyNeg.projectName, 'Mapping', 'Negated "不涉及 mapping" alone must NEVER route to Mapping');

    // 5f. Real Dec 14 10:34 colleague message in "校招团队使用线索运营平台需求对齐" mentioning "撞库" & "字段映射 / field mapping"
    //     MUST stay in Talent_Leads (colleague requests routed cleanly to Talent_Leads, NOT hijacked to Mapping)!
    const r7 = router.routeMessageToProject({
      text: '明确 Professional 底层是 major，直接改 Major；同时排查全部静态枚举英文 field mapping。 4. 我已私信 Phyllis 一次收齐撞库、QR、字段映射三类证据：项目/时间/样例 ID 或邮箱，并提醒先不要重传。',
      chatType: 'group',
      chatName: '校招团队使用线索运营平台需求对齐',
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r7.decision, 'routed');
    assert.equal(r7.projectName, 'Talent_Leads', `Colleague "撞库/field mapping" inside Talent_Leads group must stay in Talent_Leads, got ${r7.projectName} (${r7.reason})`);

    // 5g. Genuine positive Mapping request still routes cleanly to Mapping
    const r8 = router.routeMessageToProject({
      text: '帮我跟进一下 Mapping 海外人才寻访供应商评测进度',
      chatType: 'p2p',
      agentId: 'antigravity',
      projects,
      defaultWorkspace: dirs.coAgents
    });
    assert.equal(r8.decision, 'routed');
    assert.equal(r8.projectName, 'Mapping');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. default-cli-project & ephemeral tmp dirs never hijack real Antigravity projects, and pre-route flags default fallback', async () => {
  const warRoom = require('../war-room');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coagents-cli-proj-'));
  try {
    const fakeHome = path.join(tmpDir, 'home');
    const coAgents = path.join(fakeHome, 'Desktop', 'Co_Agents');
    const talentLeads = path.join(fakeHome, 'Desktop', 'Talent_Leads');
    const geminiProjects = path.join(fakeHome, '.gemini', 'config', 'projects');
    const brainDir = path.join(fakeHome, '.gemini', 'antigravity', 'brain');
    fs.mkdirSync(coAgents, { recursive: true });
    fs.mkdirSync(talentLeads, { recursive: true });
    fs.mkdirSync(geminiProjects, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });

    // Real Co_Agents project sorts before default-cli-project.json alphabetically!
    fs.writeFileSync(path.join(geminiProjects, '518ce190-real.json'), JSON.stringify({
      id: '518ce190-d5c9-4ce3-94ed-1e0f8a5ddfc9',
      name: 'Co_Agents',
      projectResources: { resources: [{ folderUri: `file://${coAgents}` }] }
    }));
    fs.writeFileSync(path.join(geminiProjects, 'default-cli-project.json'), JSON.stringify({
      id: 'default-cli-project',
      name: 'CLI Project',
      projectResources: {}
    }));
    fs.writeFileSync(path.join(geminiProjects, '93fc5dac-tl.json'), JSON.stringify({
      id: '93fc5dac-2730-46c9-9856-c428f6c082bf',
      name: 'Talent_Leads',
      projectResources: { resources: [{ folderUri: `file://${talentLeads}` }] }
    }));

    const agyProjs = router.readAntigravityProjects({ homeDir: fakeHome, brainDir });
    assert.equal(agyProjs.length, 2);
    assert.ok(!agyProjs.some(p => p.projectId === 'default-cli-project' || p.name === 'CLI Project'));

    const projects = router.discoverProjects({
      homeDir: fakeHome,
      config: {
        defaultWorkspace: coAgents,
        agents: [{ id: 'antigravity', type: 'antigravity', enabled: true, brainDir }]
      },
      deps: {
        readAntigravityProjects: () => [
          ...agyProjs,
          {
            projectId: 'default-cli-project',
            name: 'CLI Project',
            dirs: [coAgents, fakeHome, '/private/tmp/memoryos-ops.xyz/agy'],
            recentTitles: ['polluted'],
            lastActiveAt: 999999
          }
        ],
        readCodexProjects: () => [],
        readDshWorkspaces: () => [],
        readClaudeProjects: () => [
          { dir: '/private/tmp', title: 'tmp', recentTitles: [], lastActiveAt: 1, sessionCount: 1 }
        ],
        extractWorkspaceDocHints: () => []
      },
      force: true
    });

    const co = projects.find(p => p.canonicalDir === router.canonicalizeDir(coAgents, fakeHome));
    assert.ok(co, 'Co_Agents project must exist');
    assert.equal(co.name, 'Co_Agents', 'default-cli-project must NEVER overwrite Co_Agents name');
    assert.equal(co.key, 'co_agents');
    assert.equal(co.agentRefs.antigravity.projectId, '518ce190-d5c9-4ce3-94ed-1e0f8a5ddfc9');
    assert.ok(!co.dirs.some(d => d.includes('memoryos-ops')), 'ephemeral tmp dirs must be filtered');
    assert.ok(!co.dirs.includes(fakeHome), 'home dir must not be attached to Co_Agents');
    assert.ok(!projects.some(p => p.name === 'CLI Project'), 'CLI Project must never appear as a discovered project');

    // buildCandidateProjectsPromptDesc must include projects beyond index 5
    const many = Array.from({ length: 8 }, (_, idx) => ({
      key: `proj-${idx + 1}`,
      name: `Project ${idx + 1}`,
      dir: path.join(fakeHome, 'Desktop', `proj-${idx + 1}`),
      aliases: idx === 7 ? ['特殊别名八'] : [],
      recentTitles: idx === 7 ? ['目标主题八'] : [],
      agentRefs: {}
    }));
    const desc = warRoom.buildCandidateProjectsPromptDesc(many);
    assert.match(desc, /proj-8/);
    assert.match(desc, /特殊别名八/);

    // planWarRoomMission marks generic prompt as default fallback, explicit prompt as matched
    const cfg = {
      defaultWorkspace: coAgents,
      warRoom: { commanderAgentId: 'antigravity', autoTriage: false, autoProjectMatch: true },
      agents: [{ id: 'antigravity', name: 'Antigravity', type: 'antigravity', tier: 'T1', enabled: true }]
    };
    const fallbackPlan = await warRoom.planWarRoomMission({
      rawPrompt: '帮我核对一下刚才改动是否冲突',
      allowLlmTriage: false,
      config: cfg,
      projects
    });
    assert.equal(fallbackPlan.isDefaultWorkspaceFallback, true);
    assert.equal(fallbackPlan.projectMatchSource, 'default_workspace');

    const explicitPlan = await warRoom.planWarRoomMission({
      rawPrompt: '帮我核对一下 co_agents 线上改动是否冲突',
      allowLlmTriage: false,
      config: cfg,
      projects
    });
    assert.equal(explicitPlan.isDefaultWorkspaceFallback, false);
    assert.equal(explicitPlan.projectName, 'Co_Agents');
    assert.equal(explicitPlan.projectMatchSource, 'prompt_intent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
