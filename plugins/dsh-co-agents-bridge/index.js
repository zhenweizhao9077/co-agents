import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 18791;

function resolveAbsCwd(rawCwd) {
  const home = process.env.HOME || os.homedir();
  const s = String(rawCwd || '').trim();
  if (!s || s === '~') return home;
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.resolve(home, s.slice(2));
  return path.resolve(s);
}

function log(msg) {
  try { fs.appendFileSync('/tmp/dsh-bridge.log', `[${new Date().toISOString()}] ${msg}\n`); } catch {}
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export const name = 'dsh-co-agents-bridge';
export const inject = ['sessionController', 'agents'];

export function apply(ctx) {
  log('apply() called! hasSessionController=' + !!ctx.sessionController + ' hasAgents=' + !!ctx.agents);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          hasSessionController: !!ctx.sessionController,
          hasAgents: !!ctx.agents
        });
      }

      if (req.method === 'POST' && url.pathname === '/prompt') {
        const body = await readBody(req);
        const text = String(body.text || '').trim();
        const cwd = resolveAbsCwd(body.cwd);
        let sessionId = body.sessionId ? String(body.sessionId) : '';
        if (!text) return sendJson(res, 400, { error: 'text required' });

        if (!ctx.sessionController) {
          return sendJson(res, 503, { error: 'sessionController not ready' });
        }

        if (!sessionId) {
          const created = await ctx.sessionController.create({ cwd });
          sessionId = created?.sessionId || created?.id || created?.session?.id || created;
          log('created session: ' + JSON.stringify(created));
        }

        const reqId = crypto.randomUUID();
        const ac = new AbortController();
        const result = await ctx.sessionController.prompt({
          sessionId,
          requestId: reqId,
          mode: 'queue',
          content: [{ type: 'text', text }]
        }, ac.signal);

        return sendJson(res, 200, { ok: true, sessionId, requestId: reqId, result });
      }

      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      log('HTTP error: ' + (err?.stack || err));
      return sendJson(res, 500, { error: err?.message || String(err) });
    }
  });

  server.listen(PORT, '127.0.0.1', () => {
    log(`listening on 127.0.0.1:${PORT}`);
  });

  ctx.on('dispose', () => {
    try { server.close(); } catch {}
  });
}
