#!/usr/bin/env node
/**
 * Standalone Zero-Dependency Node.js / Docker Self-Hosted E2EE Relay Server
 * Run on any $5 VPS or home server with HTTPS reverse proxy (Caddy/Nginx/Cloudflare):
 *   RELAY_API_KEY=your-secret-key RELAY_PORT=8787 node cloud-relay-worker/node-server.mjs
 */

import http from 'node:http';
import { createRelayHub } from './src/relay-core.mjs';

export function startSelfHostedRelay({
  port = Number(process.env.RELAY_PORT || 8787),
  host = process.env.RELAY_HOST || '0.0.0.0',
  apiKey = process.env.RELAY_API_KEY || ''
} = {}) {
  const hub = createRelayHub({ apiKey });

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const bodyBuf = Buffer.concat(chunks);
      const fullUrl = `http://${req.headers.host || `127.0.0.1:${port}`}${req.url || '/'}`;
      const webReq = new Request(fullUrl, {
        method: req.method || 'GET',
        headers: req.headers,
        body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : bodyBuf
      });
      const webRes = await hub.handleRequest(webReq);
      const respHeaders = {};
      webRes.headers.forEach((v, k) => { respHeaders[k] = v; });
      res.writeHead(webRes.status, respHeaders);
      const ab = await webRes.arrayBuffer();
      res.end(Buffer.from(ab));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, message: err.message }));
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        hub,
        port: actualPort,
        url: `http://127.0.0.1:${actualPort}`,
        close: () => new Promise(r => server.close(() => r()))
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startSelfHostedRelay().then(inst => {
    console.log(`[Co_Agents Self-Hosted E2EE Relay] Listening on http://0.0.0.0:${inst.port}`);
  });
}
