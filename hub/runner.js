'use strict';

/**
 * Co_Agents Unified Heterogeneous Agent Runner (v3)
 * Unifies Codex, Codex Worker, Antigravity (ACP + fallback), DeepSeek Harness (ACP + Cordis/CLI fallback),
 * WorkBuddy (streaming JSON), DoubaoWork, and Desktop agents under a single Promise + handle interface
 * with timeout watchdog, proof-based cancellation status, quota rate-limit reporting, and live progress.
 */

const fs = require('fs');
const { spawn } = require('child_process');
const broker = require('./interactive-broker');
const tokenEconomy = require('./token-economy');
const { normalizeModelForAgent } = require('./agent-settings');
const codexConnector = require('./connectors/codex');
const codexAppServer = require('./connectors/codex-appserver');
const claudeCodeConnector = require('./connectors/claude-code');
const agyConnector = require('./connectors/antigravity');
const agyAcp = require('./connectors/antigravity-acp');
const dshConnector = require('./connectors/dsh');
const dshAcp = require('./connectors/dsh-acp');
const workbuddyConnector = require('./connectors/workbuddy');
const doubaoConnector = require('./connectors/doubaowork');
const desktopConnector = require('./connectors/desktop');

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_HARD_TIMEOUT_MS = 90 * 60 * 1000;

function resolveDir(dir) {
  if (!dir || dir === '~') return process.env.HOME || process.cwd();
  return String(dir).replace(/^~/, process.env.HOME || '');
}

function resolveSafeSpawnDir(dir) {
  return broker.resolveAccessibleWorkdir(resolveDir(dir));
}

function isForeignStepSession(childThreadId, parentThreadId, stepId) {
  const owner = broker.getThreadContext(childThreadId);
  return Boolean((owner?.parentThreadId && owner.parentThreadId !== parentThreadId)
    || (owner?.stepId && owner.stepId !== stepId));
}

function detectRateLimitText(text) {
  return /(?:rate limit|429|too many requests|quota reached|quota exceeded|exhausted your (?:quota|capacity)|usage limit)/i.test(String(text || ''));
}

function runDshHeadlessFallback(prompt, cwd, timeoutMs, onProgress, { isCancelled, onProc } = {}) {
  return new Promise(resolve => {
    if (isCancelled?.()) {
      return resolve({ ok: false, code: 130, text: '', error: '已取消或被新指令中断', stopVerified: true });
    }
    const candidates = [
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
      `${process.env.HOME || ''}/.local/bin/dsh`
    ];
    const dshBin = candidates.find(p => fs.existsSync(p));
    if (!dshBin) {
      return resolve({ ok: false, code: 1, text: '', error: 'DeepSeek Harness ACP/桌面桥接均不可用且未找到本地 dsh CLI', stopVerified: true });
    }
    const workdir = resolveSafeSpawnDir(cwd);
    const { buildDshProviderPatchArgs } = require('./connectors/dialects/dsh');
    const patchArgs = buildDshProviderPatchArgs('headless');
    const proc = spawn(dshBin, ['--profile', 'headless', ...patchArgs, prompt], {
      cwd: workdir,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (isCancelled?.()) {
      try { proc.kill('SIGTERM'); } catch {}
      return resolve({ ok: false, code: 130, text: '', error: '已取消或被新指令中断', stopVerified: true });
    }
    onProc?.(proc);
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGTERM'); } catch {}
      resolve({ ok: false, code: 124, text: out.trim(), error: 'DeepSeek CLI 执行超时', stopVerified: false });
    }, timeoutMs);

    proc.stdout.on('data', chunk => {
      const s = chunk.toString('utf8');
      out += s;
      const last = s.trim().split('\n').filter(Boolean).pop();
      if (last) onProgress?.(last.slice(0, 120));
    });
    proc.stderr.on('data', chunk => { err += chunk.toString('utf8'); });
    proc.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const text = out.trim() || err.trim() || 'DeepSeek CLI 执行完成。';
      resolve({
        ok: code === 0,
        code: code ?? 0,
        text,
        rateLimited: code !== 0 && detectRateLimitText(text),
        sessionId: null,
        stopVerified: true,
        error: code === 0 ? null : text
      });
    });
    proc.on('error', e => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, code: 1, text: '', stopVerified: true, error: e.message });
    });
  });
}

function executeAgent(agent, options = {}) {
  const {
    prompt,
    cwd,
    title = '',
    projectId = '',
    projectName = '',
    resumeId = null,
    modelOverride = '',
    approvalLevel = '',
    threadContext = null,
    recordLedger = true,
    ledgerThreadId = '',
    ledgerStepId = '',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    onProgress,
    onSessionId
  } = options;

  const explicitTimeout = typeof options.timeoutMs === 'number' && options.timeoutMs > 0;
  const idleTimeoutMs = explicitTimeout ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const hardTimeoutMs = explicitTimeout
    ? Math.max(options.timeoutMs * 4, options.timeoutMs + 1000)
    : Math.max(Number(options.hardTimeoutMs) || DEFAULT_HARD_TIMEOUT_MS, idleTimeoutMs);
  const subWatchTimeoutMs = Math.max(idleTimeoutMs, hardTimeoutMs);

  const rawWorkdir = resolveDir(cwd);
  const workdir = resolveSafeSpawnDir(cwd);
  const normalizedModelOverride = modelOverride
    ? normalizeModelForAgent(agent?.id || agent?.type || '', modelOverride)
    : '';
  const effectiveThreadContext = threadContext
    ? (approvalLevel ? { ...threadContext, approvalLevel } : threadContext)
    : (approvalLevel ? { audience: 'owner_console', callerRole: 'owner', agentId: agent?.id, approvalLevel } : null);
  let cancelled = false;
  let cancelPending = false;
  let cancelFn = null;
  let detach;
  let activeSessionId = resumeId || null;
  let latestProgressText = '';
  const startedAtMs = Date.now();
  let lastActivityAtMs = startedAtMs;

  const touchActivity = snippet => {
    lastActivityAtMs = Date.now();
    if (typeof snippet === 'string' && snippet.trim()) {
      latestProgressText = snippet.trim();
    }
  };
  const emitProgress = snippet => {
    touchActivity(snippet);
    if (!cancelled && snippet) onProgress?.(snippet);
  };
  const isWaitingForHumanApproval = () => {
    try {
      if (ledgerThreadId && broker.getInteraction(ledgerThreadId)) return true;
      if (activeSessionId && agent?.id && broker.getInteraction(`${agent.id}:${activeSessionId}`)) return true;
      if (ledgerThreadId && typeof broker.getAllInteractions === 'function') {
        return broker.getAllInteractions().some(item => {
          if (!item?.threadId) return false;
          const ctx = broker.getThreadContext(item.threadId);
          return ctx?.parentThreadId === ledgerThreadId && (!ledgerStepId || ctx?.stepId === ledgerStepId);
        });
      }
    } catch {}
    return false;
  };

  // Unlike detach(), a stop during startup must follow this run when it binds.
  const cancelWhenReady = (reason = 'cancelled') => {
    cancelPending = true;
    return detach(reason);
  };
  const isCancelled = () => cancelled;
  const notifySessionId = sid => {
    if (cancelled) return;
    touchActivity();
    const cleanSid = String(sid || '').trim();
    if (!cleanSid || /^(?:dsh-)?pending-\d+$/i.test(cleanSid)) return;
    activeSessionId = cleanSid;
    if (effectiveThreadContext && agent?.id) {
      broker.setThreadContext(`${agent.id}:${cleanSid}`, effectiveThreadContext);
    }
    onSessionId?.(cleanSid);
  };

  const promise = new Promise(async resolve => {
    let settled = false;
    let watchdog = null;
    const finish = result => {
      if (settled) return;
      settled = true;
      if (watchdog) clearTimeout(watchdog);
      const normUsage = tokenEconomy.normalizeUsage(result.usage, {
        prompt,
        text: result.text || '',
        thinking: result.thinking || '',
        tools: result.tools || []
      });
      result.usage = normUsage;
      if (recordLedger && !effectiveThreadContext?.internalTriage && normUsage.totalTokens > 0) {
        const effTid = ledgerThreadId || (result.sessionId ? `${agent.id}:${result.sessionId}` : '');
        tokenEconomy.recordTurnUsage({
          threadId: effTid,
          stepId: ledgerStepId || '',
          agentId: agent.id,
          tier: agent.tier || 'T3',
          model: normalizedModelOverride || agent.defaultModel || '',
          usage: normUsage
        });
      }
      resolve(result);
    };

    const checkWatchdog = () => {
      if (settled) return;
      const now = Date.now();
      if (isWaitingForHumanApproval()) {
        lastActivityAtMs = now;
        watchdog = setTimeout(checkWatchdog, Math.min(idleTimeoutMs, 5000));
        return;
      }
      const elapsedIdle = now - lastActivityAtMs;
      const elapsedHard = now - startedAtMs;
      if (elapsedIdle >= idleTimeoutMs || elapsedHard >= hardTimeoutMs) {
        cancelled = true;
        let stopVerified = false;
        try { stopVerified = Boolean(cancelFn?.('timeout')); } catch {}
        const isHard = elapsedHard >= hardTimeoutMs && elapsedIdle < idleTimeoutMs;
        const limitMs = isHard ? hardTimeoutMs : idleTimeoutMs;
        const durLabel = limitMs >= 60000
          ? `${Math.max(1, Math.round(limitMs / 60000))} 分钟`
          : `${Math.max(1, Math.round(limitMs / 1000))} 秒`;
        finish({
          ok: false,
          code: 124,
          timedOut: true,
          text: latestProgressText || '',
          sessionId: activeSessionId || resumeId,
          stopVerified,
          unverifiableLiveness: !stopVerified,
          error: isHard
            ? `${agent.name} 执行总时长超过上限（>${durLabel}，已保留会话断点，可重试继续）`
            : `${agent.name} 连续 ${durLabel}无新响应超时（已保留会话断点，可重试继续）`
        });
        return;
      }
      const remainingIdle = Math.max(20, idleTimeoutMs - elapsedIdle);
      const remainingHard = Math.max(20, hardTimeoutMs - elapsedHard);
      watchdog = setTimeout(checkWatchdog, Math.min(remainingIdle, remainingHard, 15000));
    };
    watchdog = setTimeout(checkWatchdog, Math.min(idleTimeoutMs, hardTimeoutMs, 15000));

    // Retire this run and its watchdog without signalling a reassigned native session.
    detach = (reason = 'cancelled') => {
      cancelled = true;
      if (reason !== 'timeout') {
        finish({ ok: false, code: 130, text: '', sessionId: activeSessionId || resumeId, stopVerified: false, error: '已取消或被新指令中断' });
      }
      return false;
    };
    cancelFn = detach;

    const bindAcpTurn = (client, { sessionId, cancel }) => {
      notifySessionId(sessionId);
      cancelFn = (reason = 'cancelled') => {
        cancelled = true;
        cancelPending = true;
        // The session may have been reassigned while sendPrompt was pending.
        if (effectiveThreadContext?.parentThreadId && isForeignStepSession(
          `${agent.id}:${sessionId}`, effectiveThreadContext.parentThreadId, effectiveThreadContext.stepId
        )) return detach(reason);
        // The response is asynchronous, so the synchronous control API cannot
        // claim that the remote turn has already stopped.
        const request = cancel ? cancel() : client.cancelSession(agent.id, sessionId);
        void Promise.resolve(request).catch(err => {
          console.warn(`[Runner] Failed to cancel ${agent.id} ACP turn: ${err?.message || err}`);
        });
        if (reason !== 'timeout') {
          finish({ ok: false, code: 130, text: '', sessionId, stopVerified: false, error: '已取消或被新指令中断' });
        }
        return false;
      };
      if (cancelPending) cancelFn('cancelled');
    };

    try {
      if (agent.type === 'codex') {
        const run = codexConnector.runCodexTask(agent, {
          prompt,
          cwd: workdir,
          resumeId: resumeId || undefined,
          modelOverride: normalizedModelOverride,
          approvalLevel,
          threadContext: effectiveThreadContext,
          isCancelled,
          onEvent: ev => {
            if (cancelled) return;
            touchActivity();
            if (ev.sessionId) notifySessionId(ev.sessionId);
            if (ev.type === 'message' && ev.text) emitProgress(ev.text.slice(0, 140));
          },
          onDone: ({ code, sessionId, usage, lastText }) => {
            if (cancelled) return;
            if (sessionId) notifySessionId(sessionId);
            let thinking;
            let tools;
            if (sessionId) {
              try {
                const detail = codexConnector.getCodexMessages(agent, sessionId);
                const lastPeer = [...(detail.messages || [])].reverse().find(m => m.from === agent.id);
                if (lastPeer) {
                  thinking = lastPeer.thinking;
                  tools = lastPeer.tools;
                }
              } catch {}
            }
            const rateLimited = code !== 0 && detectRateLimitText(lastText);
            finish({
              ok: code === 0,
              code: code ?? 0,
              text: lastText || '',
              thinking,
              tools,
              usage,
              rateLimited,
              sessionId: sessionId || resumeId,
              stopVerified: true,
              error: code === 0 ? null : (lastText || `Codex exit ${code}`)
            });
          }
        });
        // The CLI can be running before it has emitted its first session ID.
        if (run?.cancel || run?.proc) {
          cancelFn = (reason = 'cancelled') => {
            cancelled = true;
            const stopped = Boolean(run.cancel ? run.cancel() : run.proc.kill('SIGTERM'));
            if (reason !== 'timeout') {
              finish({ ok: false, code: 130, text: '', sessionId: activeSessionId || resumeId, stopVerified: stopped, error: '已取消或被新指令中断' });
            }
            return stopped;
          };
        }
        return;
      }

      if (agent.type === 'claude-code') {
        cancelFn = cancelWhenReady;
        const ccRes = await claudeCodeConnector.sendPrompt(agent, {
          sessionId: resumeId || '',
          cwd: workdir,
          text: prompt,
          title,
          modelOverride: normalizedModelOverride,
          approvalLevel,
          threadContext: effectiveThreadContext,
          isCancelled,
          onSessionId: sid => {
            if (sid) notifySessionId(sid);
          },
          onProgress: snippet => {
            if (!cancelled && snippet) emitProgress(snippet);
          }
        });
        if (cancelled) {
          try { ccRes.cancel?.(); } catch {}
          return;
        }
        if (ccRes.sessionId) notifySessionId(ccRes.sessionId);
        cancelFn = (reason = 'cancelled') => {
          cancelled = true;
          const stopped = Boolean(ccRes.cancel?.());
          if (reason !== 'timeout') {
            finish({ ok: false, code: 130, text: '', sessionId: ccRes.sessionId || activeSessionId || resumeId, stopVerified: stopped, error: '已取消或被新指令中断' });
          }
          return stopped;
        };
        if (cancelPending) cancelFn('cancelled');
        const turn = await ccRes.promise;
        return finish({
          ok: Boolean(turn.ok && !turn.rateLimited),
          code: turn.ok && !turn.rateLimited ? 0 : 1,
          text: turn.text || '',
          thinking: turn.thinking,
          tools: turn.tools,
          usage: turn.usage,
          rateLimited: Boolean(turn.rateLimited),
          sessionId: turn.sessionId || ccRes.sessionId || resumeId,
          stopVerified: true,
          error: turn.ok && !turn.rateLimited ? null : (turn.error || turn.text || 'Claude Code 执行失败')
        });
      }

      if (agent.type === 'antigravity') {
        const resolvedAgProj = projectId
          ? { projectId }
          : agyConnector.resolveProjectForDir(agent, rawWorkdir);
        const targetProjectId = resolvedAgProj?.projectId || '';

        // Prefer full-duplex Antigravity ACP when available; when creating a new conversation in a
        // known Antigravity project, pre-create it via ConversationService with `projectId` first
        // so Antigravity Desktop places it natively under that exact project!
        const isExternalGroup = effectiveThreadContext?.audience === 'external_group' || Boolean(effectiveThreadContext?.taintedExternal);
        if (agyAcp.isAvailable(agent)) {
          try {
            let preCreatedId = resumeId || '';
            if (!preCreatedId && targetProjectId) {
              const pre = await agyConnector.createAntigravityConversation(agent, {
                projectId: targetProjectId,
                title: title || prompt.slice(0, 32)
              });
              if (pre.ok && pre.conversationId) {
                preCreatedId = pre.conversationId;
                notifySessionId(preCreatedId);
              }
            }
            if (cancelled) return;
            cancelFn = cancelWhenReady;
            const acpRes = await agyAcp.sendPrompt({
              isCancelled,
              agentId: agent.id,
              agentConfig: agent,
              modelOverride: normalizedModelOverride,
              approvalLevel,
              threadContext: effectiveThreadContext,
              sessionId: preCreatedId || undefined,
              cwd: workdir,
              text: prompt,
              onSessionId: sid => {
                if (sid) notifySessionId(sid);
              },
              onProgress: snippet => {
                if (!cancelled && snippet) emitProgress(snippet);
              }
            });
            if (acpRes.ok && acpRes.sessionId) {
              bindAcpTurn(agyAcp, acpRes);
              const turn = await acpRes.promise;
              return finish({
                ok: Boolean(turn.ok && !turn.rateLimited),
                code: turn.ok && !turn.rateLimited ? 0 : 1,
                stopReason: turn.stopReason || '',
                cancelled: Boolean(turn.cancelled),
                text: turn.text || '',
                thinking: turn.thinking,
                tools: turn.tools,
                usage: turn.usage,
                rateLimited: Boolean(turn.rateLimited),
                resetsAt: turn.resetsAt || null,
                sessionId: turn.sessionId || acpRes.sessionId,
                stopVerified: true,
                error: turn.ok && !turn.rateLimited ? null : (turn.error || turn.text || 'Antigravity ACP 执行失败')
              });
            }
            if (isExternalGroup) {
              return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: '外部群会话受 Fail-Closed 安全护栏保护：Antigravity ACP 未返回 sessionId，已拒绝降级执行。' });
            }
          } catch (acpErr) {
            if (cancelled) return;
            if (isExternalGroup) {
              return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: `外部群会话受 Fail-Closed 安全护栏保护：Antigravity ACP 不可用，已拒绝降级执行（${acpErr.message.slice(0, 100)}）。` });
            }
            onProgress?.(`Antigravity ACP 不可用，降级至本地会话桥接：${acpErr.message.slice(0, 60)}`);
          }
        } else if (isExternalGroup) {
          return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: '外部群会话受 Fail-Closed 安全护栏保护：Antigravity ACP 不可用，已拒绝降级执行。' });
        }

        if (cancelled) return;
        cancelFn = detach;
        let convId = resumeId;
        let beforeCount = 0;
        if (convId) {
          beforeCount = (agyConnector.getAntigravityMessages(agent, convId, { isRunning: false }).messages || [])
            .filter(m => m.from === agent.id).length;
          const sendRes = await agyConnector.sendAntigravityMessage(agent, convId, prompt);
          if (!sendRes.ok) {
            return finish({ ok: false, code: 1, text: '', sessionId: convId, stopVerified: true, error: sendRes.error });
          }
        } else {
          const createRes = await agyConnector.createAntigravityConversation(agent, {
            projectId: targetProjectId,
            title: title || prompt.slice(0, 32),
            prompt
          });
          if (!createRes.ok) {
            return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: createRes.error });
          }
          convId = createRes.conversationId;
          notifySessionId(convId);
        }
        if (cancelled) return;
        emitProgress('Antigravity 正在分析与规划...');
        let latestText = '';
        const stopWatch = agyConnector.watchAntigravityReply(agent, convId, {
          beforeCount,
          timeoutMs: subWatchTimeoutMs,
          onProgress: snippet => {
            if (!cancelled && snippet) emitProgress(snippet);
          },
          onReply: ({ text, done }) => {
            if (cancelled) return;
            if (text) {
              latestText = text;
              emitProgress(text.slice(0, 140));
            }
            if (done) {
              let thinking;
              let tools;
              try {
                const detail = agyConnector.getAntigravityMessages(agent, convId, { isRunning: false });
                const lastPeer = [...(detail.messages || [])].reverse().find(m => m.from === agent.id);
                if (lastPeer) {
                  thinking = lastPeer.thinking;
                  tools = lastPeer.tools;
                }
              } catch {}
              finish({ ok: true, code: 0, text: latestText, thinking, tools, sessionId: convId, stopVerified: true, error: null });
            }
          }
        });
        cancelFn = (reason = 'cancelled') => {
          cancelled = true;
          stopWatch?.();
          if (reason !== 'timeout') {
            finish({ ok: false, code: 130, text: latestText, sessionId: convId, stopVerified: false, error: '已取消或被新指令中断' });
          }
          return false;
        };
        return;
      }

      if (agent.type === 'dsh') {
        // 1. Prefer official `dsh --profile acp` (with auto-synced desktop provider overlay) for
        //    full-duplex streaming, remote approval, and desktop-independent execution;
        //    seamlessly falls back to Desktop Cordis Bridge (18791) if session is locked by Desktop!
        const isExternalGroup = effectiveThreadContext?.audience === 'external_group' || Boolean(effectiveThreadContext?.taintedExternal);
        const targetDshClient = dshAcp.getClientForAudience(isExternalGroup ? 'external_group' : effectiveThreadContext?.audience);
        if (targetDshClient.isAvailable(agent)) {
          try {
            cancelFn = cancelWhenReady;
            const acpRes = await targetDshClient.sendPrompt({
              isCancelled,
              agentId: agent.id,
              agentConfig: agent,
              modelOverride: normalizedModelOverride,
              approvalLevel,
              threadContext: effectiveThreadContext,
              sessionId: resumeId || undefined,
              cwd: workdir,
              text: prompt,
              onSessionId: sid => {
                if (sid) notifySessionId(sid);
              },
              onProgress: snippet => {
                if (!cancelled && snippet) emitProgress(snippet);
              }
            });
            if (acpRes.ok && acpRes.sessionId) {
              bindAcpTurn(targetDshClient, acpRes);
              const turn = await acpRes.promise;
              return finish({
                ok: Boolean(turn.ok && !turn.rateLimited),
                code: turn.ok && !turn.rateLimited ? 0 : 1,
                stopReason: turn.stopReason || '',
                cancelled: Boolean(turn.cancelled),
                text: turn.text || '',
                thinking: turn.thinking,
                tools: turn.tools,
                usage: turn.usage,
                rateLimited: Boolean(turn.rateLimited),
                resetsAt: turn.resetsAt || null,
                sessionId: turn.sessionId || acpRes.sessionId,
                stopVerified: true,
                error: turn.ok && !turn.rateLimited ? null : (turn.error || turn.text || 'DeepSeek Harness ACP 执行失败')
              });
            }
            if (isExternalGroup) {
              return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: '外部群会话受 Fail-Closed 安全护栏保护：DeepSeek 只读 ACP 未返回 sessionId，已拒绝降级执行。' });
            }
          } catch (acpErr) {
            if (cancelled) return;
            if (isExternalGroup) {
              return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: `外部群会话受 Fail-Closed 安全护栏保护：DeepSeek 只读 ACP 不可用，已拒绝降级执行（${acpErr.message.slice(0, 100)}）。` });
            }
            onProgress?.(`DeepSeek ACP 不可用，降级至桌面桥接/CLI：${acpErr.message.slice(0, 60)}`);
          }
        } else if (isExternalGroup) {
          return finish({ ok: false, code: 1, text: '', sessionId: null, stopVerified: true, error: '外部群会话受 Fail-Closed 安全护栏保护：DeepSeek 只读 ACP 不可用，已拒绝降级执行。' });
        }

        // 2. Fallback to Cordis Bridge -> dsh headless
        if (cancelled) return;
        cancelFn = detach;
        const beforeCount = resumeId
          ? (dshConnector.getDshMessages(agent, resumeId).finalAssistantCount || 0)
          : 0;
        let latestDshSid = resumeId || '';
        const r = await dshConnector.sendDshPrompt(agent, {
          sessionId: resumeId || undefined,
          cwd: workdir,
          text: prompt,
          onSessionId: realSid => {
            if (realSid) {
              latestDshSid = realSid;
              notifySessionId(realSid);
            }
          }
        });
        if (cancelled) return;
        if (!r.ok) {
          emitProgress('DeepSeek 桌面桥接未在线，切换至本地 dsh CLI 执行...');
          const fb = await runDshHeadlessFallback(prompt, workdir, subWatchTimeoutMs, emitProgress, {
            isCancelled,
            onProc: proc => {
              cancelFn = (reason = 'cancelled') => {
                cancelled = true;
                let stopped = false;
                try { stopped = Boolean(proc.kill('SIGTERM')); } catch {}
                if (reason !== 'timeout') {
                  finish({ ok: false, code: 130, text: '', sessionId: activeSessionId || resumeId, stopVerified: stopped, error: '已取消或被新指令中断' });
                }
                return stopped;
              };
            }
          });
          return finish(fb);
        }
        const sid = r.sessionId || resumeId;
        if (sid) {
          if (!/^dsh-pending-\d+$/i.test(sid)) latestDshSid = sid;
          notifySessionId(sid);
        }
        emitProgress('DeepSeek Harness 已接单，正在分析...');
        const stopDsh = dshConnector.watchDshReply(agent, sid, {
          beforeCount,
          timeoutMs: subWatchTimeoutMs,
          onProgress: snippet => {
            if (!cancelled && snippet) emitProgress(snippet);
          },
          onReply: ({ text, done, sessionId: resolvedSid }) => {
            if (cancelled) return;
            const effectiveSid = resolvedSid && !/^dsh-pending-\d+$/i.test(resolvedSid)
              ? resolvedSid
              : (latestDshSid || sid);
            if (effectiveSid) notifySessionId(effectiveSid);
            if (text) emitProgress(text.slice(0, 140));
            if (done) {
              let thinking;
              let tools = [];
              try {
                const detail = dshConnector.getDshMessages(agent, effectiveSid);
                const peerMsgs = (detail.messages || []).filter(m => m.from === agent.id);
                const recent = peerMsgs.slice(-12);
                const thinks = recent.map(m => m.thinking).filter(Boolean);
                if (thinks.length) thinking = thinks.slice(-2).join('\n\n').slice(0, 2000);
                for (const m of recent) {
                  if (Array.isArray(m.tools)) tools.push(...m.tools);
                }
                tools = tools.slice(-12);
              } catch {}
              finish({
                ok: true,
                code: 0,
                text: text || '',
                thinking,
                tools: tools.length ? tools : undefined,
                sessionId: effectiveSid,
                stopVerified: true,
                error: null
              });
            }
          }
        });
        cancelFn = (reason = 'cancelled') => {
          cancelled = true;
          stopDsh?.();
          if (reason !== 'timeout') {
            finish({ ok: false, code: 130, text: '', sessionId: latestDshSid || sid, stopVerified: false, error: '已取消或被新指令中断' });
          }
          return false;
        };
        return;
      }

      if (agent.type === 'workbuddy') {
        emitProgress('WorkBuddy 正在执行中...');
        const wbHandle = workbuddyConnector.runWorkBuddyTask(agent, {
          prompt,
          cwd: workdir,
          resumeId: resumeId || undefined,
          onProgress: snippet => {
            if (!cancelled && snippet) emitProgress(snippet);
          },
          onDone: ({ code, sessionId, tools, lastText }) => {
            if (sessionId) notifySessionId(sessionId);
            finish({
              ok: (code ?? 0) === 0,
              code: code ?? 0,
              text: lastText || '',
              tools,
              sessionId: sessionId || resumeId,
              stopVerified: true,
              error: (code ?? 0) === 0 ? null : (lastText || `WorkBuddy exit ${code}`)
            });
          }
        });
        cancelFn = (reason = 'cancelled') => {
          cancelled = true;
          wbHandle?.cancel?.();
          if (reason !== 'timeout') {
            finish({ ok: false, code: 130, text: '', sessionId: activeSessionId || resumeId, stopVerified: true, error: '已取消或被新指令中断' });
          }
          return true;
        };
        return;
      }

      if (agent.type === 'doubaowork') {
        onProgress?.('正在通过 CDP 发送指令至豆包工作...');
        const r = await doubaoConnector.sendDoubaoPrompt(agent, { text: prompt });
        return finish({
          ok: Boolean(r.ok),
          code: r.ok ? 0 : 1,
          text: r.ok ? (r.reply || '已发送到豆包工作。') : '',
          sessionId: 'cdp-active',
          stopVerified: true,
          error: r.ok ? null : (r.error || '豆包工作 CDP 发送失败')
        });
      }

      const r = desktopConnector.dispatchToDesktopAgent(agent, { prompt, cwd: workdir });
      return finish({
        ok: Boolean(r.ok),
        code: r.ok ? 0 : 1,
        text: r.note,
        sessionId: null,
        stopVerified: true,
        error: r.ok ? null : r.note
      });
    } catch (err) {
      finish({ ok: false, code: 1, text: '', sessionId: resumeId, stopVerified: true, error: err?.message || String(err) });
    }
  });

  return {
    promise,
    detach,
    get awaitingTurn() { return cancelFn === cancelWhenReady; },
    get cancelPending() { return cancelPending; },
    cancel() {
      cancelled = true;
      try { return Boolean(cancelFn?.('cancelled')); } catch { return detach(); }
    }
  };
}

module.exports = {
  executeAgent,
  isForeignStepSession,
  resolveDir
};
