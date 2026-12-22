/**
 * Cloudflare Worker + Durable Object Entrypoint for Co_Agents E2EE Relay
 * Deploy for free on Cloudflare Workers (`npx wrangler deploy`):
 *  - Global HTTPS (`https://co-agents-relay.<your-subdomain>.workers.dev`)
 *  - Single Durable Object coordinates long-polling & instant 0ms mobile command wakeup
 *  - Supports end-to-end encryption (AES-256-GCM) so Cloudflare never sees plaintext code/prompts
 */

import { createRelayHub } from './relay-core.mjs';

export interface Env {
  RELAY_DO: any;
  RELAY_API_KEY?: string;
}

export class CoAgentsRelayDO {
  private hub: ReturnType<typeof createRelayHub>;

  constructor(_state: any, env: Env) {
    this.hub = createRelayHub({ apiKey: env.RELAY_API_KEY || '' });
  }

  async fetch(request: Request): Promise<Response> {
    return this.hub.handleRequest(request);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const id = env.RELAY_DO.idFromName('global-personal-relay');
    const stub = env.RELAY_DO.get(id);
    return stub.fetch(request);
  }
};
