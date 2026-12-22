#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$REPO_DIR"

# 自动补齐脚本执行权限（防 zip 解压后丢失 +x 权限）
chmod +x "$REPO_DIR/setup.sh" "$REPO_DIR/scripts/"*.sh "$REPO_DIR/scripts/"*.mjs 2>/dev/null || true

DRY_RUN=0
LOCAL_ONLY=0
WITH_CLOUD=0
WANT_E2EE=0
PORT="${CO_AGENTS_PORT:-3210}"
DISCOVER_ARGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      DISCOVER_ARGS+=("--dry-run")
      shift
      ;;
    --no-launchd)
      DISCOVER_ARGS+=("--no-launchd")
      shift
      ;;
    --local-only)
      LOCAL_ONLY=1
      shift
      ;;
    --with-cloud)
      WITH_CLOUD=1
      shift
      ;;
    --e2ee)
      WANT_E2EE=1
      shift
      ;;
    --port)
      PORT="${2:-3210}"
      DISCOVER_ARGS+=("--port" "$PORT")
      shift 2
      ;;
    --workspace)
      DISCOVER_ARGS+=("--workspace" "${2:-}")
      shift 2
      ;;
    --json)
      DISCOVER_ARGS+=("--json")
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Co_Agents 一键零思考搭建与联通向导

用法:
  ./setup.sh [选项]
  （或直接 bash setup.sh，无需先手动 chmod）

常用模式:
  ./setup.sh                    交互式完整引导（本机 Hub + 一键搭建并配对专属云端工作台）
  ./setup.sh --local-only       仅搭建并启动本机与局域网工作台（跳过云端步骤）
  ./setup.sh --with-cloud       自动进入专属飞书妙搭云端部署与配对流程
  ./setup.sh --dry-run          只扫描本机环境预览结果，不改动任何文件或守护进程

其他选项:
  --workspace <目录>            指定默认工作区目录（默认 ~/Desktop）
  --port <端口>                 指定本地 Hub 监听端口（默认 3210）
  --e2ee                        在配对云端时自动开启端到端加密（E2EE）
  --no-launchd                  仅生成配置，不注册 macOS 后台守护进程
  -h, --help                    显示帮助信息
EOF
      exit 0
      ;;
    *)
      DISCOVER_ARGS+=("$1")
      shift
      ;;
  esac
done

INTERACTIVE=1
if [ ! -t 0 ]; then
  INTERACTIVE=0
fi

echo "============================================================"
echo "  Co_Agents 一键搭建与联通向导（本机 + 手机 5G 私有工作台）"
echo "============================================================"

# 1. 基础环境预检
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 20+（推荐 Node 24）："
  echo "  brew install node"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "[错误] 当前 Node.js 版本为 $(node -v)，Co_Agents 至少需要 Node.js 20+（推荐 Node 24）。"
  exit 1
fi

# 2. 自动扫描本机 Agents、生成 hub/config.json、同步插件并注册本地 24h 守护进程
node "$REPO_DIR/scripts/discover-and-configure.mjs" "${DISCOVER_ARGS[@]}"

if [ "$DRY_RUN" -eq 1 ]; then
  exit 0
fi

# 读取实际写入的端口（若用户此前已有配置）
if [ -f "$REPO_DIR/hub/config.json" ]; then
  CFG_PORT="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).port||"")}catch{}' "$REPO_DIR/hub/config.json")"
  [ -n "$CFG_PORT" ] && PORT="$CFG_PORT"
fi

# 3. 等待本地 Hub 启动并探活
echo ""
echo "正在探活本地 Co_Agents Hub (http://127.0.0.1:${PORT}) ..."
HUB_READY=0
for _ in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/bootstrap" >/dev/null 2>&1; then
    HUB_READY=1
    break
  fi
  sleep 1
done

LOCAL_URL="http://127.0.0.1:${PORT}"
LAN_URL=""
if [ "$HUB_READY" -eq 1 ]; then
  BOOT_TMP="$(mktemp)"
  curl -fsS "http://127.0.0.1:${PORT}/api/bootstrap" >"$BOOT_TMP" 2>/dev/null || true
  BOOT_LINES="$(node - "$BOOT_TMP" "$PORT" <<'NODE_EOF'
const fs = require('fs');
let localUrl = '', lanUrl = '', agentCount = 0, threadCount = 0;
try {
  const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  localUrl = String(d.network?.localUrl || '').replace(/[\r\n]/g, '');
  lanUrl = String(d.network?.lanUrl || '').replace(/[\r\n]/g, '');
  agentCount = (d.agents || []).length;
  threadCount = (d.threads || []).length;
} catch {}
console.log(localUrl || ('http://127.0.0.1:' + process.argv[3]));
console.log(lanUrl);
console.log(String(agentCount));
console.log(String(threadCount));
NODE_EOF
)"
  rm -f "$BOOT_TMP"
  LOCAL_URL="$(printf '%s\n' "$BOOT_LINES" | sed -n '1p')"
  LAN_URL="$(printf '%s\n' "$BOOT_LINES" | sed -n '2p')"
  AGENT_COUNT="$(printf '%s\n' "$BOOT_LINES" | sed -n '3p')"
  THREAD_COUNT="$(printf '%s\n' "$BOOT_LINES" | sed -n '4p')"

  echo "[✓] 本地 Co_Agents Hub 启动成功！"
  echo "  • 本机管理地址:       $LOCAL_URL"
  [ -n "$LAN_URL" ] && echo "  • 局域网/手机访问:    $LAN_URL"
  echo "  • 已接入 Agent 数:    $AGENT_COUNT （现有会话: $THREAD_COUNT）"
else
  echo "[警告] 本地 Hub 暂未在 15 秒内响应，请查看日志: $REPO_DIR/hub/data/hub.err.log"
fi

# 4. Output Quickstart Summary & Remote Access Options
echo ""
echo "============================================================"
echo "  Co_Agents War Room is Ready"
echo "============================================================"
echo "  • Local War Room:   $LOCAL_URL"
[ -n "$LAN_URL" ] && echo "  • LAN / Mobile URL: $LAN_URL"
echo "  • MCP Server:       node $REPO_DIR/hub/mcp-server.js"
echo ""
echo "  5G Mobile & Remote Access Options (Zero Vendor Lock-In):"
echo "    1. Native PWA + Web Push (No IM needed):"
echo "       ./scripts/expose-https.sh              # Tailscale Serve or Cloudflare Tunnel"
echo "    2. Telegram Bot (Global 1-click approvals):"
echo "       Set telegram.botToken in hub/config.json, then send /pair <pairToken> to your bot"
echo "    3. E2EE Cloud Relay (Cloudflare Workers Free Tier or Docker):"
echo "       cd cloud-relay-worker && npm run deploy:cf"
echo "       ./scripts/pair-cloud.sh <worker-url> <ticket> <api-key> --e2ee"
echo "    4. Feishu / Lark Team Bridge (Optional):"
echo "       ./scripts/add-lark-agent.sh"
echo "============================================================"

if [ "$INTERACTIVE" -eq 1 ] && [ "$HUB_READY" -eq 1 ]; then
  printf "Open local War Room in browser now (%s)? [Y/n] " "$LOCAL_URL"
  read -r REPLY_OPEN || REPLY_OPEN=""
  if [ -z "$REPLY_OPEN" ] || [[ "$REPLY_OPEN" =~ ^[Yy]$ ]]; then
    command -v open >/dev/null 2>&1 && open "$LOCAL_URL" >/dev/null 2>&1 || true
  fi
fi
