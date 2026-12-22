#!/usr/bin/env bash
set -euo pipefail

# Co_Agents One-Click HTTPS Tunnel Helper (Tailscale Serve or Cloudflare Tunnel)
# Exposes local 127.0.0.1:3210 over a valid HTTPS certificate so iOS/Android Home Screen
# PWAs and native Web Push notifications work over 5G with zero cloud database.

PORT="${CO_AGENTS_PORT:-3210}"
MODE="${1:-auto}"

if [ "$MODE" = "-h" ] || [ "$MODE" = "--help" ]; then
  cat <<'EOF'
Usage:
  ./scripts/expose-https.sh [auto|tailscale|cloudflare]

Modes:
  tailscale   Expose local Hub privately via `tailscale serve` (*.ts.net valid HTTPS)
  cloudflare  Expose local Hub via `cloudflared tunnel` (pairToken authentication enforced)
  auto        Prefer Tailscale if installed, otherwise fallback to cloudflared
EOF
  exit 0
fi

PAIR_TOKEN=""
if [ -f "hub/data/state.json" ]; then
  PAIR_TOKEN="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync("hub/data/state.json","utf8")).pairToken||"")}catch{}')"
fi

run_tailscale() {
  echo "[Co_Agents] Configuring private HTTPS endpoint via Tailscale Serve -> http://127.0.0.1:${PORT} ..."
  tailscale serve --bg "${PORT}"
  echo ""
  echo "[✓] Tailscale HTTPS active! Open your *.ts.net URL with your pairing token:"
  [ -n "$PAIR_TOKEN" ] && echo "    Append: /?token=${PAIR_TOKEN}"
  echo "    Add to iOS/Android Home Screen to enable native Web Push lock-screen approvals."
}

run_cloudflare() {
  echo "[Co_Agents] Starting Cloudflare HTTPS Tunnel -> http://127.0.0.1:${PORT} ..."
  echo "[Security] Reverse-proxy requests always require your pairToken."
  [ -n "$PAIR_TOKEN" ] && echo "[Pairing Suffix] /?token=${PAIR_TOKEN}"
  exec cloudflared tunnel --url "http://127.0.0.1:${PORT}"
}

if [ "$MODE" = "tailscale" ]; then
  run_tailscale
elif [ "$MODE" = "cloudflare" ]; then
  run_cloudflare
else
  if command -v tailscale >/dev/null 2>&1; then
    run_tailscale
  elif command -v cloudflared >/dev/null 2>&1; then
    run_cloudflare
  else
    echo "[!] Neither 'tailscale' nor 'cloudflared' found on PATH."
    echo "    Install one of:"
    echo "      • Tailscale (private mesh HTTPS):  brew install --cask tailscale"
    echo "      • Cloudflare Tunnel (public HTTPS): brew install cloudflared"
    echo "    Or deploy the zero-cost E2EE Cloudflare Worker relay in ./cloud-relay-worker"
    exit 1
  fi
fi
