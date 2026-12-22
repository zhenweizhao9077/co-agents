'use strict';

/**
 * DoubaoWork (豆包工作) CDP Bridge Connector
 * Communicates with DoubaoWork Browser via Chrome DevTools Protocol (zero LLM token overhead).
 * Requires DoubaoWork launched with --remote-debugging-port=9222 (see scripts/launch-doubaowork-cdp.sh).
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_CDP_PORT = 9222;
const CDP_SCRIPT_PATH = path.resolve(__dirname, '../../scripts/launch-doubaowork-cdp.sh');

async function fetchCdpTargets(port = DEFAULT_CDP_PORT) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return [];
    const list = await res.json();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function findChatTarget(targets) {
  return (
    targets.find(t => t.type === 'page' && /doubao|chat|work/i.test(`${t.url} ${t.title}`)) ||
    targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
  );
}

function cdpEval(wsUrl, expression, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('CDP evaluate timeout'));
    }, timeoutMs);

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression,
          awaitPromise: true,
          returnByValue: true
        }
      }));
    });

    ws.addEventListener('message', ev => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === 1) {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          if (msg.error) return reject(new Error(msg.error.message || 'CDP error'));
          if (msg.result?.exceptionDetails) {
            return reject(new Error(msg.result.exceptionDetails.text || 'Page script error'));
          }
          resolve(msg.result?.result?.value);
        }
      } catch {}
    });

    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket connection failed'));
    });
  });
}

async function listDoubaoSessions(agent) {
  const port = agent.cdpPort || DEFAULT_CDP_PORT;
  const targets = await fetchCdpTargets(port);
  const page = findChatTarget(targets);
  if (!page) return [];
  return [
    {
      id: `${agent.id}:cdp-active`,
      rawId: 'cdp-active',
      type: 'single',
      agentIds: [agent.id],
      title: page.title || '豆包工作 · 当前桌面会话',
      dir: '~',
      status: 'idle',
      updatedAt: new Date().toISOString(),
      preview: '已通过 CDP 直连豆包工作当前窗口',
      source: 'doubao-cdp'
    }
  ];
}

async function getDoubaoMessages(agent) {
  const port = agent.cdpPort || DEFAULT_CDP_PORT;
  const targets = await fetchCdpTargets(port);
  const page = findChatTarget(targets);
  if (!page?.webSocketDebuggerUrl) {
    return {
      dir: '~',
      messages: [
        {
          from: agent.id,
          text: `豆包工作尚未以 CDP 桥接模式启动。请运行一次 \`${CDP_SCRIPT_PATH}\` 启动豆包工作，即可直接双向同步桌面会话。`,
          time: ''
        }
      ]
    };
  }
  try {
    const items = await cdpEval(page.webSocketDebuggerUrl, `(() => {
      const nodes = Array.from(document.querySelectorAll('[class*="message"], [data-testid*="message"], article'));
      const out = [];
      for (const el of nodes.slice(-24)) {
        const txt = (el.innerText || '').trim();
        if (!txt || txt.length < 2) continue;
        const cls = String(el.className || '');
        const isUser = /user|self|mine|right|human/i.test(cls);
        out.push({ from: isUser ? 'me' : '${agent.id}', text: txt.slice(0, 2000), time: '' });
      }
      return out;
    })()`);
    return {
      dir: '~',
      messages: Array.isArray(items) && items.length
        ? items
        : [{ from: agent.id, text: '已连接豆包工作当前窗口，可直接发消息对话。', time: '' }]
    };
  } catch (err) {
    return { dir: '~', messages: [{ from: agent.id, text: `读取窗口消息失败: ${err.message}`, time: '' }] };
  }
}

async function sendDoubaoPrompt(agent, { text }) {
  const port = agent.cdpPort || DEFAULT_CDP_PORT;
  const targets = await fetchCdpTargets(port);
  const page = findChatTarget(targets);
  if (!page?.webSocketDebuggerUrl) {
    return {
      ok: false,
      error: `未检测到豆包工作 CDP 端口 (${port})。请用 \`${CDP_SCRIPT_PATH}\` 启动豆包工作后重试。`
    };
  }

  const encoded = JSON.stringify(text);
  try {
    const reply = await cdpEval(page.webSocketDebuggerUrl, `(async () => {
      const input = document.querySelector('textarea, [contenteditable="true"], input[type="text"]');
      if (!input) return { ok: false, error: '未在豆包工作页面找到输入框，请确认已打开对话页' };
      const beforeTexts = Array.from(document.querySelectorAll('[class*="message"], article')).map(n => (n.innerText || '').trim());
      input.focus();
      if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
        if (setter) setter.call(input, ${encoded});
        else input.value = ${encoded};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        input.innerText = ${encoded};
        input.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${encoded} }));
      }
      await new Promise(r => setTimeout(r, 120));
      const sendBtn = document.querySelector('button[type="submit"], [class*="send" i]:not([disabled])');
      if (sendBtn) sendBtn.click();
      else input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));

      // Wait up to 12s for new stable text block
      let lastText = '';
      let stableTicks = 0;
      for (let i = 0; i < 24; i++) {
        await new Promise(r => setTimeout(r, 500));
        const cur = Array.from(document.querySelectorAll('[class*="message"], article')).map(n => (n.innerText || '').trim()).filter(Boolean);
        const tail = cur[cur.length - 1] || '';
        if (tail && tail !== ${encoded} && tail !== beforeTexts[beforeTexts.length - 1]) {
          if (tail === lastText) {
            stableTicks++;
            if (stableTicks >= 3) return { ok: true, reply: tail };
          } else {
            lastText = tail;
            stableTicks = 0;
          }
        }
      }
      return { ok: true, reply: lastText || '已发送到豆包工作桌面端，正在生成中…' };
    })()`, 20000);
    return reply || { ok: true, reply: '已发送到豆包工作。' };
  } catch (err) {
    return { ok: false, error: `CDP 桥接执行失败: ${err.message}` };
  }
}

function getDoubaoStatus(agent) {
  const st = (() => { try { return fs.statSync(agent.dataDir); } catch { return null; } })();
  if (st && Date.now() - st.mtimeMs < 60 * 1000) return 'running';
  return 'idle';
}

module.exports = {
  listDoubaoSessions,
  getDoubaoMessages,
  sendDoubaoPrompt,
  getDoubaoStatus
};
