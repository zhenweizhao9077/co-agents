# Security Policy & Architecture

Co_Agents orchestrates local CLI coding agents (`claude`, `codex`, `agy`, `dsh`) that can read files and run shell commands on your developer machine. Security is enforced across four layers.

## 1. Local Loopback, DNS Rebinding & Reverse-Proxy Hardening

- **Loopback-First Binding**: `hub/config.example.json` binds to `127.0.0.1` by default (`--lan` opts into `0.0.0.0`).
- **DNS Rebinding Defense**: Local browser requests without an explicit `pairToken` must originate from `127.0.0.1` / `::1`, carry a strict loopback `Host` header (`127.0.0.1`, `localhost`, or `[::1]`), and carry `Sec-Fetch-Site: same-origin` (or a loopback `Origin`). Requests bearing non-loopback `Host` headers (e.g., `evil.example:3210`) are rejected.
- **Reverse-Proxy Authentication**: Any request traversing a reverse proxy (`X-Forwarded-For`, `CF-Connecting-IP`, `X-Forwarded-Host`, etc.) or arriving via a non-loopback `Host` (such as Cloudflare Tunnel or `tailscale serve`) **always requires** a valid `pairToken` (`Authorization: Bearer`, `?token=`, or `HttpOnly` pairing cookie).

## 2. Four-Level Execution Guardrails

Every agent operates under one of four approval policies configurable live in the War Room or via Telegram/Feishu:

1. `readonly`: Blocks all file-mutation tools and non-read-only shell commands.
2. `ask`: Routes every write or shell command to the `Needs You` queue (Web Push, Telegram, or Feishu card) for manual approval.
3. `turbo` *(Recommended Default)*: Auto-approves safe workspace reads/edits/tests in `<1ms`, while deterministically blocking **Gate 0/1 Red Lines** (destructive commands, credential directories like `~/.ssh` / `~/.aws`, privilege escalation, and prompt-injection exfiltration) and **always pausing** on agent clarification questions.
4. `full-auto`: Auto-approves cross-directory development operations while still blocking catastrophic system destruction and credential theft.

## 3. End-to-End Encryption (E2EE) & Web Push

- **Cloud Relay (`cloud-relay-worker`)**: Optional `AES-256-GCM + HKDF-SHA256` envelope encryption (`hub/e2ee.js`). The relay stores and forwards opaque ciphertext envelopes; the symmetric key never leaves your local machine and mobile browser `localStorage`.
- **Web Push (`hub/web-push.js`)**: Payloads are encrypted per RFC 8291 (`aes128gcm`) using per-subscriber P-256 ECDH keys and authenticated with local VAPID (`ES256`) keys stored with `0600` permissions.

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories on this repository rather than opening a public issue. Include reproduction steps and affected configuration.
