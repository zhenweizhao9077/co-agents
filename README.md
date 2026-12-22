# Co_Agents

**Zero-dependency local multi-agent War Room for Claude Code, OpenAI Codex, Antigravity & DeepSeek — with mobile 5G approvals via Web Push PWA, Telegram, and E2EE Cloud Relay.**

[简体中文](./README.zh-CN.md) · [Security Policy](./SECURITY.md) · [License (Apache-2.0)](./LICENSE)

---

## Why Co_Agents?

Most multi-agent tools just tile terminals side by side. **Co_Agents** is a **zero-runtime-npm-dependency** control plane (`~50k LOC` pure Node.js) that runs directly on your Mac or Linux workstation with **zero extra LLM orchestrator token tax**:

1. **Native Full-Duplex Protocols (0 Wrapper SDK Overhead)**
   - **Claude Code**: Full-duplex `stream-json` + `stdio` permission gating (`--resume` session continuity, out-of-the-box official Anthropic login/API compatibility).
   - **OpenAI Codex**: Official `app-server --stdio` bidirectional streaming, mid-flight steering, and isolated multi-profile workers (`CODEX_HOME`).
   - **Google Antigravity & ACP Agents**: Standard `agy acp --stdio` bidirectional permissions, structured `ask_question` capture, and live quota tracking.
   - **DeepSeek / Cross-Model Reviewers**: Heterogeneous review seat with quota protection.

2. **Compute Tier Economics & 5-Part Structured Escalation**
   - Organizes your subscriptions into **T1 (Frontier SOTA)**, **T2 (Heterogeneous Code Review)**, and **T3 (High-Throughput Parallel Workers)**.
   - **Git Worktree DAG Isolation**: Runs concurrent agents on isolated branches with pre-merge conflict dry-runs, syntax gates, and unified line-number diffs.
   - **1-Click Escalation**: When a fast worker stalls, Co_Agents distills the North-Star goal, live `git diff`, error signals, attempted trajectory, and `.co_agents/REPO_MEMORY.md` to hand off cleanly to a T1 model.

3. **4-Level Guardrails + Mobile 5G Approvals (No Vendor Lock-In)**
   - Live-switch each agent between `readonly`, `ask`, `turbo` *(Guardrailed Turbo: `<1ms` safe workspace auto-approve + deterministic Gate 0/1 red-line blocking)*, and `full-auto`.
   - **4 Remote Channels Built In**:
     - **Mobile PWA + Native Web Push (`RFC 8291 / VAPID`)**: Lock-screen approval alerts on iOS 16.4+ & Android over Tailscale or Cloudflare Tunnel — **no IM bot required**.
     - **Telegram Bot Bridge**: Outbound long-polling (`getUpdates`, zero public IP), live-edited progress cards (`🟡 → 🔵 → 🟢`), Forum Topic session binding, and inline approval buttons.
     - **E2EE Cloud Relay (`cloud-relay-worker/`)**: Free serverless Cloudflare Worker + Durable Object (or 1-file self-hosted Docker relay) using `AES-256-GCM + HKDF-SHA256` so the cloud never sees plaintext code.
     - **Feishu / Lark Team Matrix *(Optional)***: Interactive Card 2.0 callbacks and multi-bot group collaboration.

---

## Quick Start (macOS & Linux)

Requires **Node.js 20+** (Node 22+ recommended). Zero `npm install` needed for the local Hub!

```bash
git clone https://github.com/zhenweizhao9077/co-agents.git
cd co-agents
bash setup.sh --local-only
```

`setup.sh` auto-discovers installed CLIs (`claude`, `codex`, `agy`, `dsh`) on your machine, generates `hub/config.json` (bound to `127.0.0.1:3210` by default), and registers a background user service (`launchd` on macOS, `systemd --user` on Linux).

To run manually in the foreground without a background daemon:

```bash
node scripts/discover-and-configure.mjs --no-daemon
npm start
```

---

## Remote & Mobile 5G Setup (Pick Any)

### Option A: Zero-IM Mobile PWA + Native Web Push (Tailscale / Cloudflare Tunnel)

Expose your local Hub over a valid `https://` certificate so iOS/Android Home Screen PWAs can receive native lock-screen Web Push alerts:

```bash
./scripts/expose-https.sh tailscale     # Private *.ts.net HTTPS (Tailscale Serve)
# or
./scripts/expose-https.sh cloudflare    # Cloudflare Tunnel (pairToken enforced)
```

Open `https://<your-tunnel-domain>/?token=<pairToken>` on your phone, tap **Add to Home Screen**, and enable Push notifications.

### Option B: Telegram Bot (1-Click Global Mobile Control)

1. Create a bot via `@BotFather` on Telegram and paste the token into `hub/config.json`:
   ```json
   "telegram": {
     "enabled": true,
     "botToken": "123456789:ABCDEF...",
     "mirrorWebTasks": true
   }
   ```
2. Restart the Hub (`npm start` or `bash setup.sh --local-only`).
3. Send `/pair <your-hub-pairToken>` to your Telegram bot to lock Owner access to your Telegram account.

### Option C: Zero-Trust E2EE Cloud Relay (Cloudflare Workers Free Tier or Docker)

If your phone cannot run a mesh VPN while out on 5G, deploy your own private encrypted relay:

```bash
# 1) Deploy to Cloudflare Workers Free Tier
cd cloud-relay-worker
npx wrangler secret put RELAY_API_KEY
npm run deploy:cf

# 2) Or self-host anywhere with Node 22 / Docker (zero npm dependencies)
RELAY_API_KEY=your-secret PORT=8787 node cloud-relay-worker/node-server.mjs
```

Open your Relay URL, click **`+ Pair Ticket`**, and pair your workstation with end-to-end encryption:

```bash
./scripts/pair-cloud.sh https://co-agents-relay.<you>.workers.dev <ticket> <RELAY_API_KEY> --e2ee
```

---

## Architecture

```text
co-agents/
├── setup.sh                         # Zero-dependency auto-discovery & daemon wizard (macOS/Linux)
├── hub/                             # Pure Node.js local control plane (0 runtime npm packages)
│   ├── server.js                    # HTTP + SSE API, DNS-rebinding & reverse-proxy token guard
│   ├── war-room.js                  # L1/L2/L3 task triage, project affinity & 5-part escalation
│   ├── collab.js & worktree.js      # Git Worktree parallel DAGs, merge gates & unified diffs
│   ├── interactive-broker.js        # 4-level policy engine, Gate 0/1 red lines & Needs You queue
│   ├── web-push.js & web/sw.js      # Native RFC 8291 aes128gcm + RFC 8292 VAPID Web Push
│   ├── telegram-bridge.js           # Native HTTP long-polling Telegram bot & inline approvals
│   ├── lark-bridge.js               # Optional Feishu/Lark Card 2.0 multi-bot bridge
│   ├── relay-worker.js & e2ee.js    # Outbound long-polling client + AES-256-GCM E2EE codec
│   ├── repo-memory.js               # Cross-agent bi-temporal .co_agents/REPO_MEMORY.md
│   ├── token-economy.js             # Usage ledger, cache hit tracking & zero-ROI circuit breaker
│   ├── mcp-server.js                # Collaboration MCP Server v3
│   └── connectors/                  # Claude Code, Codex App-Server, ACP Core, Antigravity, DSH
├── cloud-relay-worker/              # Portable E2EE Cloud Relay (Cloudflare Worker DO + Node/Docker)
└── scripts/
    ├── discover-and-configure.mjs   # Idempotent CLI scanner & config generator
    ├── expose-https.sh              # 1-command Tailscale Serve / Cloudflare Tunnel HTTPS helper
    └── verify-oss-hygiene.mjs       # Secret/hygiene scanner, syntax gate & bundle parity check
```

---

## Verification & Testing

```bash
npm run verify:oss
npm test
```

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).
