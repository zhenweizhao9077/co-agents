'use strict';

/**
 * Co_Agents Feishu Card 2.0 Factory (Zero external dependencies)
 * Builds clean, compliant Feishu Interactive Card 2.0 JSON for:
 *  - Task progress & live-updated status cards (yellow -> blue -> green/red/grey)
 *  - Needs You approval / question / Decision Gate / circuit-breaker interactive cards
 *  - Multi-agent Collab squad progress & one-click merge cards
 *  - Scheduled Bot report cards
 *  - Quota overview cards
 *  - One-click collaboration group welcome cards
 */

const MAX_TEXT_LEN = 3200;

function clip(text, max = MAX_TEXT_LEN) {
  const s = String(text || '').trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 24)}\n\n…（内容较长，完整内容请打开工作台查看）`;
}

function escapePlain(text, max = 96) {
  return String(text || '')
    .replace(/<at\s+[^>]*>[\s\S]*?<\/at>/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, max);
}

function makeButton({ label, type = 'default', value = null, url = '', size = 'small', width = 'default', confirm = null }) {
  const behaviors = [];
  if (value && typeof value === 'object') {
    behaviors.push({ type: 'callback', value });
  }
  if (url && /^https?:\/\//i.test(url)) {
    behaviors.push({ type: 'open_url', default_url: url });
  }
  const btn = {
    tag: 'button',
    text: { tag: 'plain_text', content: escapePlain(label, 48) },
    type,
    size,
    width,
    behaviors
  };
  if (confirm && confirm.title) {
    btn.confirm = {
      title: { tag: 'plain_text', content: escapePlain(confirm.title, 48) },
      text: { tag: 'plain_text', content: escapePlain(confirm.text || '', 120) }
    };
  }
  return btn;
}

function buttonRow(buttons) {
  const valid = (buttons || []).filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) {
    return {
      tag: 'column_set',
      flex_mode: 'none',
      columns: [
        {
          tag: 'column',
          width: 'weighted',
          weight: 1,
          elements: [valid[0]]
        }
      ]
    };
  }
  return {
    tag: 'column_set',
    flex_mode: 'flow',
    horizontal_spacing: '8px',
    columns: valid.map(btn => ({
      tag: 'column',
      width: 'auto',
      elements: [btn]
    }))
  };
}

function makeCard({ title, subtitle = '', template = 'blue', tags = [], summary = '', elements = [] }) {
  const header = {
    title: { tag: 'plain_text', content: escapePlain(title, 80) },
    template
  };
  if (subtitle) {
    header.subtitle = { tag: 'plain_text', content: escapePlain(subtitle, 96) };
  }
  if (Array.isArray(tags) && tags.length) {
    header.text_tag_list = tags.slice(0, 3).map(t => ({
      tag: 'text_tag',
      text: { tag: 'plain_text', content: escapePlain(t.text || t, 24) },
      color: t.color || 'neutral'
    }));
  }
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: escapePlain(summary || title, 120) }
    },
    header,
    body: {
      direction: 'vertical',
      vertical_spacing: '8px',
      padding: '12px',
      elements: elements.filter(Boolean)
    }
  };
}

const STATUS_META = {
  starting: { template: 'yellow', tag: '启动中', color: 'yellow', icon: '🟡' },
  running: { template: 'blue', tag: '执行中', color: 'blue', icon: '🔵' },
  waiting: { template: 'orange', tag: '待你确认', color: 'orange', icon: '🟠' },
  done: { template: 'green', tag: '已完成', color: 'green', icon: '🟢' },
  failed: { template: 'red', tag: '执行失败', color: 'red', icon: '🔴' },
  stopped: { template: 'grey', tag: '已中止', color: 'neutral', icon: '⚪' }
};

function buildProgressCard({
  agentName = 'Co_Agents',
  agentSub = '',
  status = 'running',
  prompt = '',
  liveStep = '',
  output = '',
  threadId = '',
  webUrl = '',
  durationSec = null,
  footerNote = '',
  projectName = '',
  projectDir = '',
  routeReason = '',
  switchPickId = '',
  mentionFooter = '',
  deliveryMode = 'thread'
}) {
  const st = STATUS_META[status] || STATUS_META.running;
  const title = `${st.icon} ${agentName}${agentSub ? ` · ${agentSub}` : ''}`;
  const subtitleParts = [];
  if (projectName) subtitleParts.push(`📁 ${escapePlain(projectName, 28)}`);
  if (prompt) subtitleParts.push(escapePlain(prompt, 48));
  if (typeof durationSec === 'number' && durationSec >= 0) subtitleParts.push(`${durationSec}s`);
  const subtitle = subtitleParts.join(' · ');

  const elements = [];
  if (projectName || projectDir) {
    const projLine = projectDir
      ? `📁 **目标项目**：**${escapePlain(projectName || projectDir, 40)}** (\`${escapePlain(projectDir, 80)}\`)`
      : `📁 **目标项目**：**${escapePlain(projectName, 40)}**`;
    const reasonSuffix = routeReason ? `\n<font color='grey'>分流依据：${escapePlain(routeReason, 96)}</font>` : '';
    elements.push({
      tag: 'markdown',
      content: `${projLine}${reasonSuffix}`
    });
  }
  if (status === 'starting' || status === 'running') {
    elements.push({
      tag: 'markdown',
      content: `**当前进展**\n${clip(liveStep || '正在连接本机 Agent 并执行任务…', 800)}`
    });
    if (output) {
      elements.push({
        tag: 'markdown',
        content: `**最新输出预览**\n${clip(output, 1600)}`
      });
    }
  } else if (status === 'waiting') {
    elements.push({
      tag: 'markdown',
      content: `**等待您的确认**\n${clip(liveStep || output || '请在下方审批卡片或工作台中做出选择。', 1200)}`
    });
  } else {
    elements.push({
      tag: 'markdown',
      content: clip(output || liveStep || (status === 'done' ? '任务已完成。' : '任务已结束。'), MAX_TEXT_LEN)
    });
  }

  const actions = [];
  if ((status === 'starting' || status === 'running') && threadId) {
    actions.push(makeButton({
      label: '⏹ 中止本轮',
      type: 'danger',
      value: { coAction: 'stop_thread', threadId }
    }));
  }
  if (switchPickId) {
    actions.push(makeButton({
      label: '🔀 换项目重跑',
      type: 'default',
      value: { coAction: 'open_project_picker', pickId: switchPickId }
    }));
  }
  if (webUrl) {
    actions.push(makeButton({
      label: status === 'done' ? '🔍 打开工作台 / 看 Diff' : '🌐 打开工作台',
      type: actions.length === 0 ? 'primary_filled' : 'default',
      url: webUrl
    }));
  }
  if (mentionFooter) {
    elements.push({
      tag: 'markdown',
      content: mentionFooter
    });
  }

  const row = buttonRow(actions);
  if (row) elements.push(row);

  const defaultReplyHint = deliveryMode === 'chat'
    ? '群内直接 @ 我即可继续对话'
    : '直接在当前话题回复即可继续追问';
  const note = footerNote || (threadId ? `会话 ID: ${threadId} · ${defaultReplyHint}` : '');
  if (note) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${escapePlain(note, 160)}</font>`
    });
  }

  const tags = [{ text: st.tag, color: st.color }];
  if (projectName) tags.push({ text: escapePlain(projectName, 20), color: 'indigo' });

  return makeCard({
    title,
    subtitle,
    template: st.template,
    tags,
    summary: `[${st.tag}] ${agentName}${projectName ? ` · ${projectName}` : ''}: ${escapePlain(output || liveStep || prompt, 64)}`,
    elements
  });
}

function buildNeedsYouCard({
  item,
  resolved = false,
  resolvedText = '',
  webUrl = ''
}) {
  const kindMap = {
    permission: { label: '权限审批', icon: '🔐', template: 'orange', color: 'orange' },
    question: { label: 'Agent 提问', icon: '💬', template: 'blue', color: 'blue' },
    decision_gate: { label: '协同决策门', icon: '🚧', template: 'orange', color: 'orange' },
    circuit_broken: { label: '3次失败熔断', icon: '⛔', template: 'red', color: 'red' },
    review_rejected: { label: '审查未通过', icon: '⚠️', template: 'orange', color: 'orange' },
    economy_guard: { label: '预算护栏暂停', icon: '💰', template: 'orange', color: 'orange' },
    collab_failed: { label: '子任务失败', icon: '⚠️', template: 'red', color: 'red' }
  };
  const km = kindMap[item.kind] || { label: '待你决策', icon: '🔔', template: 'orange', color: 'orange' };
  const warningText = item.securityWarning || item.policyReason || '';
  const template = resolved ? 'green' : (warningText ? 'red' : km.template);
  const tagText = resolved ? '已处理' : km.label;
  const tagColor = resolved ? 'green' : (warningText ? 'red' : km.color);

  const elements = [];
  if (warningText && !resolved) {
    elements.push({
      tag: 'markdown',
      content: `⚠️ **安全护栏预警**：<font color='red'>${escapePlain(warningText, 180)}</font>`
    });
  }

  // Clear decision context: which session, where it came from, workspace, and original task
  const ctxLines = [];
  if (item.threadTitle || item.threadId) {
    const src = item.originLabel ? ` · ${escapePlain(item.originLabel, 48)}` : '';
    ctxLines.push(`**所属会话**：${escapePlain(item.threadTitle || item.threadId, 72)}${src}`);
  }
  if (item.workspace) {
    ctxLines.push(`**工作目录**：\`${escapePlain(item.workspace, 90)}\``);
  }
  if (item.taskSummary) {
    ctxLines.push(`**当前任务**：${escapePlain(item.taskSummary, 140)}`);
  }
  if (item.actionType === 'resolve_gate') {
    const gateIdLabel = String(item.gateId || item.id || '').trim();
    if (gateIdLabel) {
      ctxLines.push(`**门禁标识**：\`${escapePlain(gateIdLabel, 64)}\``);
    }
  }
  if (ctxLines.length) {
    elements.push({
      tag: 'markdown',
      content: ctxLines.join('\n')
    });
  }

  const hasStructuredQuestions = Array.isArray(item.questions) && item.questions.length > 0;
  if (hasStructuredQuestions) {
    const qBlocks = item.questions.map((q, idx) => {
      const multi = q.isMultiSelect ? '（可多选）' : '';
      const header = `**Q${idx + 1}. ${escapePlain(q.question || '', 160)}**${multi}`;
      const opts = Array.isArray(q.options) && q.options.length
        ? q.options.map((o, oi) => `${oi + 1}. ${escapePlain(typeof o === 'string' ? o : (o?.label || ''), 140)}`).join('\n')
        : '';
      return opts ? `${header}\n${opts}` : header;
    }).join('\n\n');
    elements.push({
      tag: 'markdown',
      content: `**${escapePlain(item.title || km.label, 100)}**\n\n${clip(qBlocks, 2400)}`
    });
  } else {
    const detailStr = clip(item.detail || '需要你确认后才能继续执行。', 1400);
    const looksLikeCmd = item.kind === 'permission' && (detailStr.includes('\n') || /[|&>$/-]/.test(detailStr));
    const detailBlock = looksLikeCmd
      ? `**${escapePlain(item.title || km.label, 100)}**\n\`\`\`\n${detailStr.replace(/```/g, "'''")}\n\`\`\``
      : `**${escapePlain(item.title || km.label, 100)}**\n${detailStr}`;
    elements.push({
      tag: 'markdown',
      content: detailBlock
    });
  }

  if (resolved) {
    elements.push({
      tag: 'markdown',
      content: `✅ **已处理**：${escapePlain(resolvedText || '已提交响应，Agent 已继续执行', 180)}`
    });
  } else if (item.actionType === 'desktop_prompt' || item.interactive === false) {
    const buttons = [];
    const waitId = String(item.id || '').trim();
    const nativeReqId = String(item.nativeRequestId || '').trim();
    if (item.nativeInteractive === true && waitId) {
      const firstQ = hasStructuredQuestions && item.questions.length === 1 ? item.questions[0] : null;
      if (firstQ && Array.isArray(firstQ.options) && firstQ.options.length) {
        firstQ.options.slice(0, 4).forEach((opt, idx) => {
          const olabel = typeof opt === 'string' ? opt : (opt.label || opt.value || `选项 ${idx + 1}`);
          const oid = typeof opt === 'string' ? olabel : (opt.id || olabel);
          buttons.push(makeButton({
            label: olabel,
            type: idx === 0 ? 'primary_filled' : 'default',
            value: {
              coAction: 'desktop_respond',
              waitId,
              threadId: item.threadId,
              nativeRequestId: nativeReqId,
              questionId: firstQ.id || 'q1',
              optionId: oid,
              answerLabel: olabel
            }
          }));
        });
      } else {
        const dOpts = Array.isArray(item.options) && item.options.length
          ? item.options.slice(0, 3)
          : [
              { id: 'allow', label: '✅ 允许', style: 'primary' },
              { id: 'reject', label: '❌ 拒绝', style: 'danger' }
            ];
        dOpts.forEach((opt, idx) => {
          const oid = typeof opt === 'string' ? opt : (opt.id || String(idx + 1));
          const olabel = typeof opt === 'string' ? opt : (opt.label || opt.id || `选项 ${idx + 1}`);
          const isDanger = opt.style === 'danger' || /reject|deny|cancel|abort/i.test(oid);
          buttons.push(makeButton({
            label: olabel,
            type: isDanger ? 'danger' : (idx === 0 ? 'primary_filled' : 'default'),
            value: {
              coAction: 'desktop_respond',
              waitId,
              threadId: item.threadId,
              nativeRequestId: nativeReqId,
              optionId: oid,
              decision: oid,
              optionLabel: olabel
            }
          }));
        });
      }
    }
    if (waitId && item.threadId) {
      buttons.push(makeButton({
        label: '🔄 核验原生状态',
        type: buttons.length === 0 ? 'primary_filled' : 'default',
        value: {
          coAction: 'desktop_check_status',
          waitId,
          threadId: item.threadId
        }
      }));
    }
    if (webUrl) {
      buttons.push(makeButton({ label: '🌐 打开工作台查看', type: 'default', url: webUrl }));
    }
    const row = buttonRow(buttons);
    if (row) elements.push(row);
    const desktopHint = item.nativeInteractive === true
      ? '本问询已绑定本机桌面原生回调，点击选项后将校验原生处理回执并自动更新卡片状态。'
      : '本问询来自本机桌面应用原生弹窗，未暴露原生回调接口，系统不会以续聊消息代替审批；请在桌面端确认后点击「核验原生状态」或等待自动同步。';
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${desktopHint}</font>`
    });
  } else {
    const options = Array.isArray(item.options) ? item.options : [];
    const buttons = [];

    if (item.actionType === 'resolve_gate') {
      const gateId = String(item.gateId || item.id || '').trim();
      const normalized = options.length
        ? options.slice(0, 4).map((o, i) => ({
            label: typeof o === 'string' ? o : (o.label || o.id || `方案 ${i + 1}`),
            val: typeof o === 'string' ? o : (o.label || o.id || String(i + 1))
          }))
        : [
            { label: '✅ 同意继续', val: '同意继续执行' },
            { label: '⏹ 暂缓并调整', val: '暂缓并重新评估方案' }
          ];
      normalized.forEach((opt, idx) => {
        buttons.push(makeButton({
          label: opt.label,
          type: idx === 0 ? 'primary_filled' : 'default',
          value: {
            coAction: 'resolve_gate',
            threadId: item.threadId,
            stepId: item.stepId,
            gateId,
            decision: opt.val
          }
        }));
      });
    } else if (item.actionType === 'review_rework' || item.kind === 'review_rejected') {
      buttons.push(makeButton({
        label: '✅ 批准通过',
        type: 'primary_filled',
        value: {
          coAction: 'approve_review',
          threadId: item.threadId,
          stepId: item.stepId,
          itemId: item.id
        }
      }));
      buttons.push(makeButton({
        label: '🔄 打回上游修复',
        type: 'default',
        value: {
          coAction: 'review_rework',
          threadId: item.threadId,
          stepId: item.stepId,
          itemId: item.id
        }
      }));
      buttons.push(makeButton({
        label: '🔁 重新复审',
        type: 'default',
        value: {
          coAction: 'retry_step',
          threadId: item.threadId,
          stepId: item.stepId,
          itemId: item.id
        }
      }));
    } else if (item.actionType === 'retry_step' || item.actionType === 'reopen') {
      buttons.push(makeButton({
        label: '🔄 重置熔断并重试',
        type: 'primary_filled',
        value: {
          coAction: 'retry_step',
          threadId: item.threadId,
          stepId: item.stepId,
          itemId: item.id
        }
      }));
      buttons.push(makeButton({
        label: '▶ 重启全部未完成',
        type: 'default',
        value: {
          coAction: 'restart_unfinished',
          threadId: item.threadId,
          itemId: item.id
        }
      }));
    } else if (hasStructuredQuestions && !options.length) {
      // Structured interactive question(s) (e.g. Claude AskUserQuestion / Codex elicitation)
      if (item.questions.length === 1 && Array.isArray(item.questions[0].options) && item.questions[0].options.length) {
        const q = item.questions[0];
        q.options.slice(0, 4).forEach((opt, idx) => {
          const olabel = typeof opt === 'string' ? opt : (opt.label || opt.value || `选项 ${idx + 1}`);
          const oid = typeof opt === 'string' ? olabel : (opt.id || olabel);
          buttons.push(makeButton({
            label: olabel,
            type: idx === 0 ? 'primary_filled' : 'default',
            value: {
              coAction: 'answer_question',
              threadId: item.threadId,
              requestId: item.id,
              ...(item.childThreadId ? { childThreadId: item.childThreadId } : {}),
              ...(item.stepId ? { stepId: item.stepId } : {}),
              questionId: q.id || 'q1',
              optionId: oid,
              answerLabel: olabel
            }
          }));
        });
      }
    } else {
      // Standard interactive permission / question
      const opts = options.length
        ? options.slice(0, 3)
        : [
            { id: 'allow', label: '✅ 允许', style: 'primary' },
            { id: 'reject', label: '❌ 拒绝', style: 'danger' }
          ];
      let primaryAllowId = '';
      opts.forEach((opt, idx) => {
        const oid = typeof opt === 'string' ? opt : (opt.id || String(idx + 1));
        const olabel = typeof opt === 'string' ? opt : (opt.label || opt.id || `选项 ${idx + 1}`);
        const isDanger = opt.style === 'danger' || /reject|deny|cancel|abort/i.test(oid);
        if (!primaryAllowId && !isDanger) primaryAllowId = oid;
        const btnType = isDanger ? 'danger' : (idx === 0 ? 'primary_filled' : 'default');
        buttons.push(makeButton({
          label: olabel,
          type: btnType,
          value: {
            coAction: 'respond',
            threadId: item.threadId,
            requestId: item.id,
            ...(item.childThreadId ? { childThreadId: item.childThreadId } : {}),
            ...(item.stepId ? { stepId: item.stepId } : {}),
            optionId: oid,
            optionLabel: olabel
          }
        }));
      });

      // Safe "Auto-approve this session" button for non-high-risk permissions (never shown on questions or warnings)
      if (item.kind === 'permission' && item.allowAutoApprove !== false && !warningText && primaryAllowId) {
        buttons.push(makeButton({
          label: '⚡ 本会话自动审批',
          type: 'default',
          value: {
            coAction: 'auto_approve_thread',
            threadId: item.threadId,
            requestId: item.id,
            ...(item.childThreadId ? { childThreadId: item.childThreadId } : {}),
            ...(item.stepId ? { stepId: item.stepId } : {}),
            optionId: primaryAllowId,
            optionLabel: '允许并开启本会话自动审批'
          }
        }));
      }
    }

    if (webUrl) {
      buttons.push(makeButton({ label: '🌐 工作台详情', type: 'default', url: webUrl }));
    }
    const row = buttonRow(buttons);
    if (row) elements.push(row);

    const gateIdHint = String(item.gateId || item.id || '').trim();
    const hint = item.actionType === 'resolve_gate'
      ? `也可直接引用本卡片回复，或发 /decide ${gateIdHint ? `${gateIdHint} ` : ''}<序号或说明>（仅限 Owner 本人操作）`
      : (hasStructuredQuestions
          ? '可点击上方选项，或直接引用本卡片回复您的选择/自定义答复（仅限 Owner 本人操作）'
          : '也可直接回复 /approve、/reject 或 /choose <序号>（仅限 Owner 本人操作）');
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${hint}</font>`
    });
  }

  const subtitleParts = [];
  if (item.stepLabel) subtitleParts.push(escapePlain(item.stepLabel, 48));
  else if (item.threadTitle) subtitleParts.push(`会话：${escapePlain(item.threadTitle, 44)}`);
  if (item.originLabel) subtitleParts.push(escapePlain(item.originLabel, 36));
  const subtitle = subtitleParts.join(' · ');

  return makeCard({
    title: `${km.icon} ${km.label} · ${item.agentName || item.agentId || 'Co_Agents'}`,
    subtitle,
    template,
    tags: [{ text: tagText, color: tagColor }],
    summary: `[${km.label}] ${item.agentName || 'Co_Agents'} · ${escapePlain(item.threadTitle || item.title || item.detail, 64)}`,
    elements
  });
}

function buildCollabOverviewCard({ thread, webUrl = '' }) {
  const steps = (Array.isArray(thread.steps) ? thread.steps : []).filter(s => s && s.kind !== 'followup');
  const stateIcon = {
    pending: '⏳',
    ready: '🟡',
    active: '🔵',
    paused: '⏸',
    blocked: '🚧',
    done: '✅',
    skipped: '⏭',
    failed: '❌',
    terminated: '⏹',
    abandoned: '⚪'
  };
  const isStepRejectedReview = s => Boolean(
    s?.state === 'failed' && (s?.reviewRejected || (s?.kind === 'review' && s?.verdict === 'CHANGES_REQUESTED'))
  );
  const rejectedReviewCount = steps.filter(isStepRejectedReview).length;
  const doneCount = steps.filter(s => (s.state === 'done' || s.state === 'skipped') && !isStepRejectedReview(s)).length;
  const activeCount = steps.filter(s => s.state === 'active').length;
  const pausedCount = steps.filter(s => s.state === 'paused').length;
  const blockedCount = steps.filter(s => s.state === 'blocked').length;
  const failedCount = steps.filter(s => s.state === 'failed' && !isStepRejectedReview(s)).length;
  const terminatedCount = steps.filter(s => s.state === 'terminated').length;
  const pendingMerge = steps.filter(s => s.worktree?.hasChanges && !s.worktree.merged && !s.worktree.discarded);

  let template = 'blue';
  let statusTag = `${doneCount}/${steps.length} 完成`;
  let tagColor = 'blue';
  if (thread.cancelled || (terminatedCount > 0 && activeCount === 0 && failedCount === 0 && rejectedReviewCount === 0)) {
    template = 'grey';
    tagColor = 'neutral';
    statusTag = `已结束 (${doneCount}/${steps.length})`;
  } else if (rejectedReviewCount > 0) {
    template = 'orange';
    tagColor = 'orange';
    statusTag = `验收未通过 (${rejectedReviewCount})`;
  } else if (failedCount > 0) {
    template = 'red';
    tagColor = 'red';
    statusTag = `有 ${failedCount} 项失败`;
  } else if (blockedCount > 0) {
    template = 'orange';
    tagColor = 'orange';
    statusTag = `待决策 (${blockedCount})`;
  } else if (pausedCount > 0 && activeCount === 0) {
    template = 'orange';
    tagColor = 'orange';
    statusTag = `已暂停 (${pausedCount})`;
  } else if (steps.length > 0 && doneCount === steps.length) {
    template = 'green';
    tagColor = 'green';
    statusTag = '全部完成';
  }

  const orchVer = Number(thread.orchestrationVersion) || 1;
  const history = Array.isArray(thread.orchestrationHistory) ? thread.orchestrationHistory : [];
  const latestRev = history.length ? history[history.length - 1] : null;
  const revBanner = (orchVer > 1 && latestRev && latestRev.action !== 'init')
    ? `🧭 **编排 v${orchVer}** · ${escapePlain(latestRev.title || latestRev.triggerStatus || '动态重排', 64)}${latestRev.reason ? `\n<font color='grey'>${escapePlain(latestRev.reason, 96)}</font>` : ''}\n\n`
    : '';

  const lines = steps.map((s, idx) => {
    const ic = isStepRejectedReview(s) ? '⚠️' : (stateIcon[s.state] || '•');
    const wt = s.worktree?.changedCount ? ` · 改动 ${s.worktree.changedCount} 文件` : '';
    const detail = s.checkpoint?.comment || s.progress || s.error || '';
    const ordTag = `${idx + 1}. `;
    return `${ic} **${ordTag}${escapePlain(s.title || s.label, 48)}** (\`${s.agentId}\`)${wt}${detail ? `\n   <font color='grey'>${escapePlain(detail, 90)}</font>` : ''}`;
  });

  const elements = [
    {
      tag: 'markdown',
      content: `${revBanner}${lines.length ? lines.join('\n') : '正在由 Leader 拆解协同任务计划…'}`
    }
  ];

  const buttons = [];
  if (pendingMerge.length > 0) {
    buttons.push(makeButton({
      label: `🔀 一键合并 Worktree (${pendingMerge.length})`,
      type: 'primary_filled',
      value: { coAction: 'merge_all', threadId: thread.id },
      confirm: {
        title: '确认合并 Worktree 分支',
        text: `将把 ${pendingMerge.length} 个已完成的子任务分支合并回主工作区。`
      }
    }));
  }
  const hasRestartable = failedCount > 0 || rejectedReviewCount > 0 || pausedCount > 0 || terminatedCount > 0 || Boolean(thread.cancelled);
  if (hasRestartable && activeCount === 0) {
    buttons.push(makeButton({
      label: '▶ 重启未完成工位',
      type: buttons.length === 0 ? 'primary_filled' : 'default',
      value: { coAction: 'restart_unfinished', threadId: thread.id }
    }));
  }
  if (activeCount > 0 || thread.status === 'running') {
    buttons.push(makeButton({
      label: '⏹ 全部中止',
      type: 'danger',
      value: { coAction: 'stop_thread', threadId: thread.id }
    }));
  }
  if (webUrl) {
    buttons.push(makeButton({
      label: '🔍 打开工作台 / 看结果',
      type: buttons.length === 0 ? 'primary_filled' : 'default',
      url: webUrl
    }));
  }
  const row = buttonRow(buttons);
  if (row) elements.push(row);

  return makeCard({
    title: `⚡ 多 Agent 协同 · ${escapePlain(thread.squadName || thread.title, 48)}`,
    subtitle: `模式: ${thread.mode || 'dag'}${orchVer > 1 ? ` · 编排 v${orchVer}` : ''} · 工作区: ${escapePlain(thread.dir || '~', 42)}`,
    template,
    tags: [{ text: statusTag, color: tagColor }],
    summary: `[协同小队] ${thread.title} (${statusTag})`,
    elements
  });
}

function formatDeliverablesMarkdown(deliverables = {}) {
  if (!deliverables || typeof deliverables !== 'object') return '';
  const lines = [];
  if (deliverables.reportPath) {
    lines.push(`• **完整报告**：\`${escapePlain(deliverables.reportPath, 140)}\``);
  }
  if (deliverables.outputPath && deliverables.outputPath !== deliverables.reportPath) {
    lines.push(`• **完整产出文件**：\`${escapePlain(deliverables.outputPath, 140)}\``);
  }
  if (deliverables.handoffPath) {
    lines.push(`• **协同交接记录**：\`${escapePlain(deliverables.handoffPath, 140)}\``);
  }
  if (Array.isArray(deliverables.branches) && deliverables.branches.length) {
    const bText = deliverables.branches.slice(0, 6).map(b => `\`${escapePlain(b, 64)}\``).join('、');
    lines.push(`• **Worktree 分支**：${bText}`);
  }
  if (Array.isArray(deliverables.files) && deliverables.files.length) {
    const shown = deliverables.files.slice(0, 8).map(f => `\`${escapePlain(f, 80)}\``).join('、');
    const more = deliverables.files.length > 8 ? ` 等共 ${deliverables.files.length} 个文件` : '';
    lines.push(`• **涉及文件**：${shown}${more}`);
  }
  if (Array.isArray(deliverables.artifacts) && deliverables.artifacts.length) {
    const aText = deliverables.artifacts.slice(0, 6).map(a => `\`${escapePlain(a, 100)}\``).join('、');
    lines.push(`• **归档产物**：${aText}`);
  }
  if (Array.isArray(deliverables.links) && deliverables.links.length) {
    const lText = deliverables.links.slice(0, 5).map(u => `[${escapePlain(u, 64)}](${u})`).join('\n  ');
    lines.push(`• **产出链接**：${lText}`);
  }
  return lines.join('\n');
}

function buildBotReportCard({
  botId,
  botName,
  avatar = '🤖',
  agentId = '',
  workspace = '',
  runId = '',
  ok = true,
  summary = '',
  error = '',
  outputPath = '',
  deliverables = null,
  fullOutputUrl = '',
  webUrl = ''
}) {
  const elements = [];
  const metaParts = [];
  if (agentId) metaParts.push(`Agent: \`${escapePlain(agentId, 32)}\``);
  if (workspace && workspace !== '~') metaParts.push(`工作区: \`${escapePlain(workspace, 80)}\``);
  if (runId) metaParts.push(`轮次: \`${escapePlain(runId, 36)}\``);
  if (metaParts.length) {
    elements.push({ tag: 'markdown', content: `<font color='grey'>${metaParts.join(' · ')}</font>` });
  }
  elements.push({
    tag: 'markdown',
    content: ok ? clip(summary || '本轮巡检完成，无异常。', MAX_TEXT_LEN) : `执行失败：\n${clip(error || '未知错误', 1200)}`
  });
  const delivObj = { ...(deliverables || {}), ...(outputPath ? { outputPath } : {}) };
  const delivMd = formatDeliverablesMarkdown(delivObj);
  if (delivMd) {
    elements.push({
      tag: 'markdown',
      content: `**完整产出与索引**\n${delivMd}`
    });
  }
  const buttons = [];
  if (fullOutputUrl) {
    buttons.push(makeButton({ label: '📄 查看完整输出', type: 'primary_filled', url: fullOutputUrl }));
  }
  if (botId) {
    buttons.push(makeButton({
      label: '▶ 立即再跑一次',
      type: buttons.length === 0 ? 'primary_filled' : 'default',
      value: { coAction: 'run_bot', botId }
    }));
  }
  if (webUrl) {
    buttons.push(makeButton({ label: '🌐 打开工作台', type: 'default', url: webUrl }));
  }
  const row = buttonRow(buttons);
  if (row) elements.push(row);

  return makeCard({
    title: `${avatar} 常驻 Bot 汇报 · ${botName || botId}`,
    template: ok ? 'green' : 'red',
    tags: [{ text: ok ? '巡检完成' : '执行异常', color: ok ? 'green' : 'red' }],
    summary: `[Bot ${botName || botId}] ${escapePlain(ok ? summary : error, 70)}`,
    elements
  });
}

function buildTaskCompletionSummaryCard({
  title = '任务完成',
  status = 'done',
  originLabel = '',
  agentNames = [],
  workspace = '',
  summary = '',
  steps = [],
  deliverables = null,
  threadId = '',
  turnId = '',
  unmergedWorktreeCount = 0,
  fullOutputUrl = '',
  webUrl = '',
  footerNote = ''
}) {
  const isFailed = status === 'failed' || status === 'error';
  const isMergePending = !isFailed && (status === 'ready_to_merge' || unmergedWorktreeCount > 0);
  const template = isFailed ? 'red' : (isMergePending ? 'blue' : 'green');
  const statusTag = isFailed ? '执行失败' : (isMergePending ? `已完成 · 待合并(${unmergedWorktreeCount})` : '已完成');
  const tagColor = isFailed ? 'red' : (isMergePending ? 'blue' : 'green');
  const icon = isFailed ? '🔴' : (isMergePending ? '📦' : '✅');

  const elements = [];
  const metaLines = [];
  if (originLabel) metaLines.push(`**来源入口**：${escapePlain(originLabel, 48)}`);
  if (Array.isArray(agentNames) && agentNames.length) {
    metaLines.push(`**参与 Agent**：${escapePlain(agentNames.join(' · '), 96)}`);
  }
  if (workspace && workspace !== '~') {
    metaLines.push(`**工作目录**：\`${escapePlain(workspace, 96)}\``);
  }
  if (metaLines.length) {
    elements.push({ tag: 'markdown', content: metaLines.join('\n') });
  }

  elements.push({
    tag: 'markdown',
    content: `**执行小结**\n${clip(summary || (isFailed ? '任务执行失败，请打开工作台查看详情。' : '任务已执行完成。'), 2200)}`
  });

  if (Array.isArray(steps) && steps.length) {
    const stepLines = steps.slice(0, 10).map(s => {
      const stIcon = s.state === 'done' ? '✅' : (s.state === 'skipped' ? '⏭️' : (s.state === 'failed' ? '❌' : '•'));
      const snip = s.summary ? `：${escapePlain(s.summary, 110)}` : '';
      return `${stIcon} **${escapePlain(s.title || s.label || s.id, 44)}** (\`${escapePlain(s.agentId || '', 24)}\`)${snip}`;
    });
    elements.push({
      tag: 'markdown',
      content: `**各工位交付明细**\n${stepLines.join('\n')}`
    });
  }

  const delivMd = formatDeliverablesMarkdown(deliverables || {});
  if (delivMd) {
    elements.push({
      tag: 'markdown',
      content: `**任务产出与完整内容**\n${delivMd}`
    });
  }

  const buttons = [];
  if (isMergePending && threadId) {
    buttons.push(makeButton({
      label: `🔀 一键合并 Worktree (${unmergedWorktreeCount})`,
      type: 'primary_filled',
      value: { coAction: 'merge_all', threadId },
      confirm: {
        title: '确认合并 Worktree 分支',
        text: `将把 ${unmergedWorktreeCount} 个已完成的子任务分支合并回主工作区。`
      }
    }));
  }
  if (fullOutputUrl) {
    buttons.push(makeButton({
      label: '📄 查看完整产出',
      type: buttons.length === 0 ? 'primary_filled' : 'default',
      url: fullOutputUrl
    }));
  }
  if (webUrl) {
    buttons.push(makeButton({
      label: '🔍 打开工作台 / 看详情',
      type: buttons.length === 0 ? 'primary_filled' : 'default',
      url: webUrl
    }));
  }
  const row = buttonRow(buttons);
  if (row) elements.push(row);

  const noteParts = [];
  if (threadId) noteParts.push(`任务: ${threadId}`);
  if (turnId) noteParts.push(`标识: ${turnId}`);
  if (footerNote) noteParts.push(footerNote);
  if (noteParts.length) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${escapePlain(noteParts.join(' · '), 180)}</font>`
    });
  }

  const tags = [{ text: statusTag, color: tagColor }];
  if (originLabel) tags.push({ text: escapePlain(originLabel, 20), color: 'indigo' });

  return makeCard({
    title: `${icon} 任务完成汇报 · ${escapePlain(title, 54)}`,
    subtitle: agentNames.length ? agentNames.join(' + ') : '',
    template,
    tags,
    summary: `[${statusTag}] ${escapePlain(title, 52)} · ${escapePlain(summary, 52)}`,
    elements
  });
}

function buildQuotaCard({ items = [], webUrl = '' }) {
  const iconMap = { rate_limited: '🔴', warning: '🟡', ok: '🟢', unavailable: '⚫', unknown: '⚪' };
  const hasAlert = items.some(i => i.status === 'rate_limited' || i.status === 'warning');
  const lines = items.map(it => {
    const pct = typeof it.usedPct === 'number' ? `已用 **${Math.round(it.usedPct)}%**` : `\`${it.status || 'ok'}\``;
    const win = Array.isArray(it.windows) && it.windows[0]?.label ? ` (${it.windows[0].label})` : '';
    const detail = it.detail ? ` · <font color='grey'>${escapePlain(it.detail, 48)}</font>` : '';
    return `${iconMap[it.status] || '⚪'} **${escapePlain(it.name || it.agentId, 32)}**：${pct}${win}${detail}`;
  });
  const elements = [
    {
      tag: 'markdown',
      content: lines.length ? lines.join('\n') : '暂无配额记录，执行任务后将零 Token 自动采集。'
    }
  ];
  if (webUrl) {
    elements.push(buttonRow([makeButton({ label: '🌐 打开工作台查看', type: 'default', url: webUrl })]));
  }
  return makeCard({
    title: '📊 本机 Agent 配额监控（0 额外 Token）',
    template: hasAlert ? 'orange' : 'blue',
    tags: [{ text: hasAlert ? '需关注' : '健康', color: hasAlert ? 'orange' : 'green' }],
    summary: 'Co_Agents 本机 Agent 配额总览',
    elements
  });
}

function buildGroupWelcomeCard({ groupName, dir, mode = 'free', agents = [], mentionMode = 'ambient', webUrl = '' }) {
  const agentList = agents.length
    ? agents.map(a => `• **${a.name}** (\`${a.id}\`)${a.hasOwnBot ? ' — 独立飞书分身在线' : ' — 由总管代理路由'}`).join('\n')
    : '• 已接入本机全部可用 Agent（直接 `@Agent名 任务` 即可调用）';
  const elements = [
    {
      tag: 'markdown',
      content: [
        `**工作目录**：\`${escapePlain(dir || '~', 120)}\``,
        `**协作模式**：${mode === 'free' ? '自由群聊分工（支持 @分身 接力 & 零 Token 旁听）' : `多 Agent 协同 (${mode})`}`,
        `**触发策略**：\`${mentionMode}\`（可用 \`/mention-mode always|topic|ambient|never\` 切换）`,
        '',
        '**群内成员**：',
        agentList,
        '',
        '**快捷玩法**：',
        '• 直接 `@某分身 帮我修复 xxx`，会在本话题内原地更新进度卡',
        '• 发送 `/handoff @DeepSeek 帮我 review 上面的改动` 可零损耗把上下文交接给下一个 Agent',
        '• 发送 `/squad <任务>` 或 `/review <任务>` 拉起 Worktree 并行小队并由各分身分头汇报'
      ].join('\n')
    }
  ];
  if (webUrl) {
    elements.push(buttonRow([makeButton({ label: '🌐 打开 Co_Agents 工作台', type: 'primary_filled', url: webUrl })]));
  }
  return makeCard({
    title: `🚀 协作群已就绪 · ${escapePlain(groupName, 48)}`,
    template: 'blue',
    tags: [{ text: 'Co_Agents 飞书生态', color: 'blue' }],
    summary: `Co_Agents 协作群「${groupName}」已创建`,
    elements
  });
}

function buildProjectDisambiguationCard({
  agentName = 'Co_Agents',
  prompt = '',
  reason = '',
  candidates = [],
  pickId = '',
  isGroup = false,
  resolved = false,
  resolvedProjectName = ''
}) {
  const elements = [];
  if (prompt) {
    elements.push({
      tag: 'markdown',
      content: `**待执行指令**\n${clip(prompt, 400)}`
    });
  }

  if (resolved) {
    elements.push({
      tag: 'markdown',
      content: `✅ **已分流至项目「${escapePlain(resolvedProjectName, 48)}」**，正在本机对应项目中创建新对话执行。`
    });
  } else {
    const descLines = candidates.slice(0, 6).map((c, idx) => {
      const terms = Array.isArray(c.matchedTerms) && c.matchedTerms.length
        ? ` · <font color='grey'>${escapePlain(c.matchedTerms.slice(0, 2).join('、'), 48)}</font>`
        : '';
      return `${idx + 1}. **${escapePlain(c.name, 36)}** (\`${escapePlain(c.dir, 72)}\`)${terms}`;
    });
    elements.push({
      tag: 'markdown',
      content: `${escapePlain(reason || '请选择要创建新对话的目标项目：', 120)}\n\n${descLines.join('\n')}`
    });

    const buttons = candidates.slice(0, 6).map((c, idx) => makeButton({
      label: `📁 ${escapePlain(c.name, 22)}`,
      type: idx === 0 ? 'primary_filled' : 'default',
      value: {
        coAction: 'pick_project',
        pickId,
        projectKey: c.key,
        projectDir: c.dir,
        bindGroup: false
      }
    }));

    // Split into clean rows of at most 3 buttons so Feishu renders neatly on mobile
    for (let i = 0; i < buttons.length; i += 3) {
      const row = buttonRow(buttons.slice(i, i + 3));
      if (row) elements.push(row);
    }

    if (isGroup && candidates[0]) {
      const top = candidates[0];
      const bindRow = buttonRow([
        makeButton({
          label: `📌 选「${escapePlain(top.name, 16)}」并绑定本群`,
          type: 'default',
          value: {
            coAction: 'pick_project',
            pickId,
            projectKey: top.key,
            projectDir: top.dir,
            bindGroup: true
          }
        })
      ]);
      if (bindRow) elements.push(bindRow);
    }

    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>点选任意项目将立即在 ${escapePlain(agentName, 24)} 的对应项目中新建对话并执行；也可随时用 \`#项目名 任务\` 或 \`/project 项目名\` 显式指定。</font>`
    });
  }

  return makeCard({
    title: resolved ? `✅ 已选择项目 · ${escapePlain(agentName, 32)}` : `🧭 请选择目标项目 · ${escapePlain(agentName, 32)}`,
    subtitle: resolved ? `目标项目：${escapePlain(resolvedProjectName, 40)}` : '跨项目智能分流确认',
    template: resolved ? 'green' : 'indigo',
    tags: [{ text: resolved ? '已分流' : '待选择', color: resolved ? 'green' : 'indigo' }],
    summary: `[项目分流] ${agentName}: ${escapePlain(prompt, 64)}`,
    elements
  });
}

function buildProjectsCatalogCard({
  projects = [],
  groupBindingLabel = '',
  chatName = '',
  webUrl = ''
}) {
  const badgeMap = {
    antigravity: 'AG',
    'codex-worker': 'TC',
    'codex-personal': 'CX',
    dsh: 'DS'
  };
  const lines = projects.slice(0, 12).map((p, idx) => {
    const agents = Object.keys(p.agentRefs || {}).map(k => badgeMap[k] || k).join('/');
    const agentBadge = agents ? ` [${agents}]` : '';
    const extraAliases = (p.aliases || [])
      .filter(a => a.toLowerCase() !== p.name.toLowerCase())
      .slice(0, 4)
      .join('、');
    const aliasText = extraAliases ? `\n   <font color='grey'>别名：${escapePlain(extraAliases, 72)}</font>` : '';
    return `${idx + 1}. **${escapePlain(p.name, 32)}**${agentBadge} · \`${escapePlain(p.dir, 64)}\`${aliasText}`;
  });

  const headerInfo = [];
  if (chatName) headerInfo.push(`**当前会话**：${escapePlain(chatName, 48)}`);
  if (groupBindingLabel) headerInfo.push(`**路由策略**：${escapePlain(groupBindingLabel, 72)}`);

  const elements = [];
  if (headerInfo.length) {
    elements.push({ tag: 'markdown', content: headerInfo.join('\n') });
  }
  elements.push({
    tag: 'markdown',
    content: lines.length ? lines.join('\n') : '暂未自动发现本机项目，可使用 `/dir <路径>` 手动指定工作目录。'
  });
  elements.push({
    tag: 'markdown',
    content: [
      '<font color=\'grey\'>快捷用法：</font>',
      '• <font color=\'grey\'>直接发指令（或在专群如“约面skill”里发指令）即可自动识别并路由</font>',
      '• <font color=\'grey\'>单次指定：`#interview 总结数据反馈` 或 `去 Mapping 项目查异常`</font>',
      '• <font color=\'grey\'>绑定本群：`/project Interview`（恢复自动：`/project auto`）</font>',
      '• <font color=\'grey\'>添加别名：`/project-alias Interview 约面,面试,排面` · 测试路由：`/route 文本`</font>'
    ].join('\n')
  });

  if (webUrl) {
    elements.push(buttonRow([makeButton({ label: '🌐 打开工作台', type: 'default', url: webUrl })]));
  }

  return makeCard({
    title: `🗂️ 本机自动发现项目列表（${projects.length} 个）`,
    subtitle: '支持 Antigravity / Codex Worker / Codex / DeepSeek 原生项目分流',
    template: 'indigo',
    tags: [{ text: '智能分流', color: 'indigo' }],
    summary: `Co_Agents 本机共发现 ${projects.length} 个项目`,
    elements
  });
}

function buildGroupAuthRequestCard({
  agentName = 'Co_Agents',
  senderId = '',
  senderLabel = '',
  senderType = 'user',
  chatId = '',
  chatName = '',
  ownerOpenId = '',
  promptPreview = '',
  authReqId = '',
  targetProfileKey = '',
  resolved = false,
  approved = false,
  resolvedText = ''
}) {
  const isBot = senderType === 'bot' || senderType === 'app';
  const who = senderLabel && senderLabel !== senderId
    ? `**${escapePlain(senderLabel, 48)}** (\`${escapePlain(senderId, 48)}\`)`
    : `\`${escapePlain(senderId || '未知成员', 48)}\``;
  const kindText = isBot ? '外部机器人' : '群成员';
  const ownerAt = ownerOpenId && ownerOpenId.startsWith('ou_') ? `<at id=${ownerOpenId}></at> ` : '';

  const elements = [];
  if (chatName) {
    elements.push({
      tag: 'markdown',
      content: `**所属群聊**：${escapePlain(chatName, 64)}`
    });
  }
  elements.push({
    tag: 'markdown',
    content: resolved
      ? `${approved ? '✅' : '❌'} ${escapePlain(resolvedText || (approved ? `已授权${kindText}在本群对话` : '已拒绝该授权申请'), 160)}`
      : `${ownerAt}${kindText} ${who} 请求在本群调用 **${escapePlain(agentName, 36)}**，是否允许？`
  });
  if (promptPreview && !resolved) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>触发内容预览：${escapePlain(promptPreview, 120)}</font>`
    });
  }

  if (!resolved) {
    const row = buttonRow([
      makeButton({
        label: isBot ? '✅ 允许该机器人 @ 调用' : '✅ 授权本群对话',
        type: 'primary_filled',
        value: {
          coAction: 'grant_group_access',
          chatId,
          senderId,
          senderType: isBot ? 'bot' : 'user',
          senderLabel: escapePlain(senderLabel || senderId, 48),
          ...(authReqId ? { authReqId } : {}),
          ...(targetProfileKey ? { targetProfileKey } : {})
        }
      }),
      makeButton({
        label: '❌ 拒绝',
        type: 'danger',
        value: {
          coAction: 'deny_group_access',
          chatId,
          senderId,
          senderType: isBot ? 'bot' : 'user',
          senderLabel: escapePlain(senderLabel || senderId, 48),
          ...(authReqId ? { authReqId } : {}),
          ...(targetProfileKey ? { targetProfileKey } : {})
        }
      })
    ]);
    if (row) elements.push(row);
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>仅授予本群普通对话权限，高危命令审批与代码合并仍仅限 Owner 本人；也可随时用 \`/grant\` 或 \`/revoke\` 管理。</font>`
    });
  }

  return makeCard({
    title: resolved
      ? `${approved ? '✅' : '⚪'} 群聊授权${approved ? '已通过' : '已拒绝'} · ${escapePlain(agentName, 32)}`
      : `🔑 群聊对话授权请求 · ${escapePlain(agentName, 32)}`,
    subtitle: chatName ? `群聊：${escapePlain(chatName, 48)}` : '本机安全护栏',
    template: resolved ? (approved ? 'green' : 'grey') : 'orange',
    tags: [{ text: resolved ? (approved ? '已授权' : '已拒绝') : '待主人确认', color: resolved ? (approved ? 'green' : 'neutral') : 'orange' }],
    summary: `[群聊授权] ${escapePlain(senderLabel || senderId, 32)} 申请调用 ${escapePlain(agentName, 24)}`,
    elements
  });
}

function buildDirectMessageCard({
  agentName = 'Co_Agents',
  agentSub = '',
  title = '',
  content = '',
  mentionFooter = '',
  footerNote = '',
  template = 'blue'
}) {
  const elements = [
    {
      tag: 'markdown',
      content: clip(content || '', MAX_TEXT_LEN)
    }
  ];
  if (mentionFooter) {
    elements.push({
      tag: 'markdown',
      content: mentionFooter
    });
  }
  if (footerNote) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${escapePlain(footerNote, 160)}</font>`
    });
  }
  return makeCard({
    title: title || `💬 ${agentName}${agentSub ? ` · ${agentSub}` : ''}`,
    template,
    summary: `${escapePlain(agentName, 24)}: ${escapePlain(content, 72)}`,
    elements
  });
}

function formatCompactDuration(durationSec) {
  if (typeof durationSec !== 'number' || Number.isNaN(durationSec) || durationSec < 0) return '';
  const total = Math.floor(durationSec);
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}m${String(s).padStart(2, '0')}s`;
}

function stripSensitiveProgressText(text) {
  let s = String(text || '');
  if (!s) return '';
  s = s
    .replace(/<at\s+[^>]*>[\s\S]*?<\/at>/gi, '')
    .replace(/file:\/\/[^\s"'`<>)]+/gi, '')
    .replace(/(?:\/(?:Users|private|var|tmp|opt|etc|Volumes|Applications)|~)\/[^\s"'`<>),;:]+/g, '')
    .replace(/\b(?:caint_[a-f0-9]{12,}|dqa_[a-f0-9]{16,}|cli_[a-z0-9]{8,}|ou_[a-z0-9]{8,}|oc_[a-z0-9]{8,}|om_[a-z0-9]{8,}|[a-f0-9]{32,})\b/gi, '')
    .replace(/\b(?:antigravity|codex-worker|codex-personal|dsh|workbuddy):[a-z0-9_-]{6,}\b/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function hasChinese(text) {
  return /[\u4e00-\u9fa5]/.test(String(text || ''));
}

function cleanPurposePhrase(text) {
  const firstLine = String(text || '').split(/[\r\n]/)[0] || '';
  const cleaned = stripSensitiveProgressText(firstLine)
    .replace(/^用途[:：]\s*/i, '')
    .replace(/^File\s+[^\s]+\s*/i, '')
    .replace(/^[`"'•·\-–—\s]+|[`"'•·\-–—\s.。…]+$/g, '')
    .trim();
  return cleaned;
}

function humanizeLiveStep(rawLabel = '', { status = 'running', tools = [] } = {}) {
  const st = String(status || 'running').toLowerCase();
  if (st === 'waiting') return '等待确认处理中';
  if (st === 'done') return '已完成';
  if (st === 'failed' || st === 'error') return '处理中断';

  const raw = String(rawLabel || '').trim();
  if (!raw || /^(?:正在)?执行中?[….]*$/.test(raw) || /^已派发/.test(raw) || /^正在连接/.test(raw)) {
    return '执行中';
  }
  if (/正在生成回复|生成最终|整理回复|撰写回复/.test(raw)) return '正在整理答复';
  if (/正在思考|思考中/.test(raw)) return '正在思考分析';
  if (/更新执行计划|规划步骤/.test(raw)) return '正在梳理执行步骤';

  // Match "正在执行 <toolName> · <summary>" or "正在执行 <toolName>"
  const toolMatch = raw.match(/^正在执行\s+([a-zA-Z0-9_.-]+)(?:\s*[·:：]\s*([\s\S]+))?$/);
  if (toolMatch) {
    const toolName = toolMatch[1].toLowerCase();
    const rawDetail = String(toolMatch[2] || '').trim();
    const lowDetail = rawDetail.toLowerCase();

    if (toolName === 'update_focus' || toolName === 'update_steps') {
      const phrase = cleanPurposePhrase(rawDetail);
      if (phrase && phrase.length >= 2) return phrase.slice(0, 36);
      return '正在梳理执行步骤';
    }

    if (/^(?:read_file|view_file|view_file_outline|view_code_item|grep_search|find_by_name|list_dir|glob|grep|read_resource|list_resources)$/.test(toolName)) {
      return '查阅相关资料';
    }

    if (/^(?:write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content|apply_patch)$/.test(toolName)) {
      return '整理并编写内容';
    }

    if (/^(?:search_web|web_search|read_url_content|web_fetch)$/.test(toolName) || toolName.includes('search')) {
      return '检索相关信息';
    }

    if (toolName.includes('browser') || toolName.includes('devtools') || toolName.includes('snapshot') || toolName.includes('navigate')) {
      return '查看页面与数据';
    }

    if (/^(?:invoke_subagent|run_workflow|delegate_to_agent)$/.test(toolName)) {
      return '协同推进子任务';
    }

    if (toolName.includes('lark') || toolName.includes('feishu')) {
      return '处理飞书文档与消息';
    }

    if (/^(?:run_command|bash|shell|exec_command|terminal|command|run_shell_command)$/.test(toolName)) {
      const purposeMatch = rawDetail.match(/用途[:：]\s*([^\r\n]+)/);
      if (purposeMatch) {
        const cnPurpose = cleanPurposePhrase(purposeMatch[1]);
        if (cnPurpose && hasChinese(cnPurpose) && cnPurpose.length >= 2 && !/[|;&$`<>]/.test(cnPurpose)) {
          return cnPurpose.slice(0, 36);
        }
      }
      if (/lark-cli|feishu|feishu|飞书/.test(lowDetail)) return '处理飞书文档与消息';
      if (/bytedcli|aeolus|hive|duckdb|select\s+|sql|query-editor|看板|数据/.test(lowDetail)) return '查询并核对数据';
      if (/python|node\b|npm\b|pytest|verify|test|check|build|script/.test(lowDetail)) return '运行脚本与校验';
      if (/\bgit\s+/.test(lowDetail)) return '检查代码与版本状态';
      return '执行处理与校验';
    }

    const fallbackPhrase = cleanPurposePhrase(rawDetail);
    if (fallbackPhrase && hasChinese(fallbackPhrase) && fallbackPhrase.length >= 2 && !/[|;&$`<>]/.test(fallbackPhrase)) {
      return fallbackPhrase.slice(0, 36);
    }
    return '处理任务步骤';
  }

  // Non-tool freeform label (e.g. direct Chinese focus/step title from update_focus / update_steps)
  const cleaned = cleanPurposePhrase(raw);
  if (cleaned && hasChinese(cleaned) && cleaned.length >= 2 && !/[|;&$`<>]/.test(cleaned)) {
    return cleaned.slice(0, 36);
  }

  // Fallback: inspect latest tool if provided
  if (Array.isArray(tools) && tools.length) {
    const last = tools[tools.length - 1];
    if (last?.name) {
      return humanizeLiveStep(`正在执行 ${last.name}${last.summary ? ` · ${last.summary}` : ''}`, { status });
    }
  }

  return '执行中';
}

function buildMinimalStatusCard({
  status = 'running',
  headline = '',
  stepHistory = [],
  durationSec = null
} = {}) {
  const safeHeadline = humanizeLiveStep(headline, { status });
  const durStr = formatCompactDuration(durationSec);
  const titleLabel = (status === 'done' && durStr)
    ? `${safeHeadline} · ${durStr}`
    : safeHeadline;

  let detailLines = [];
  if (status === 'done') {
    detailLines.push('<font color=\'grey\'>结果已发送至群聊。</font>');
  } else if (status === 'failed' || status === 'error') {
    detailLines.push('<font color=\'grey\'>处理过程遇到异常，请查看下方回复。</font>');
  } else {
    const cleanSteps = (Array.isArray(stepHistory) ? stepHistory : [])
      .map(item => {
        if (!item) return null;
        const label = typeof item === 'string'
          ? humanizeLiveStep(item)
          : humanizeLiveStep(item.label || '');
        if (!label) return null;
        const time = typeof item === 'object' && item.time ? `${escapePlain(item.time, 12)} ` : '';
        return `• ${time}${escapePlain(label, 42)}`;
      })
      .filter(Boolean)
      .slice(-5);

    if (cleanSteps.length) {
      detailLines.push(`<font color='grey'>${cleanSteps.join('\n')}</font>`);
    } else {
      detailLines.push('<font color=\'grey\'>• 已收到需求，正在处理中…</font>');
    }
    if (durStr) {
      detailLines.push(`<font color='grey'>已耗时 ${durStr}</font>`);
    }
  }

  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'compact',
      summary: { content: escapePlain(titleLabel, 80) }
    },
    body: {
      direction: 'vertical',
      padding: '6px 10px',
      vertical_spacing: '4px',
      elements: [
        {
          tag: 'collapsible_panel',
          expanded: false,
          padding: '2px 4px',
          vertical_spacing: '4px',
          header: {
            title: {
              tag: 'markdown',
              content: `<font color='grey'>${escapePlain(titleLabel, 48)}</font>`
            },
            width: 'auto_when_fold',
            vertical_align: 'center',
            icon_position: 'follow_text',
            icon_expanded_angle: -180
          },
          elements: [
            {
              tag: 'markdown',
              content: detailLines.join('\n')
            }
          ]
        }
      ]
    }
  };
}

module.exports = {
  buildProgressCard,
  buildMinimalStatusCard,
  humanizeLiveStep,
  buildNeedsYouCard,
  buildCollabOverviewCard,
  buildBotReportCard,
  buildTaskCompletionSummaryCard,
  buildQuotaCard,
  buildGroupWelcomeCard,
  buildProjectDisambiguationCard,
  buildProjectsCatalogCard,
  buildGroupAuthRequestCard,
  buildDirectMessageCard
};
