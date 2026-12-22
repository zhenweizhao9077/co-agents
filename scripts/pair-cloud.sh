#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_DIR"

META_FILE="$REPO_DIR/.cloud-deploy/latest.json"
ENABLE_E2EE=0
POS_ARGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --e2ee) ENABLE_E2EE=1; shift ;;
    -h|--help)
      cat <<'EOF'
用法 1（自动读取 deploy-cloud.sh 保存的云端地址与 API Key，推荐）:
  ./scripts/pair-cloud.sh <配对票据> [--e2ee]

用法 2（手动指定全部参数）:
  ./scripts/pair-cloud.sh <你的云端工作台URL> <配对票据> <OpenAPI_Key> [--e2ee]

选项:
  --e2ee   同时启用端到端加密（E2EE，云端数据库仅存密文，浏览器填入密钥后解密）
EOF
      exit 0
      ;;
    *) POS_ARGS+=("$1"); shift ;;
  esac
done

TICKET=""
CLOUD_URL=""
API_KEY=""

if [ "${#POS_ARGS[@]}" -eq 1 ]; then
  TICKET="${POS_ARGS[0]}"
  if [ -f "$META_FILE" ]; then
    CLOUD_URL="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).onlineUrl||"")}catch{}' "$META_FILE")"
    API_KEY="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).apiKey||"")}catch{}' "$META_FILE")"
  fi
elif [ "${#POS_ARGS[@]}" -ge 3 ]; then
  CLOUD_URL="${POS_ARGS[0]}"
  TICKET="${POS_ARGS[1]}"
  API_KEY="${POS_ARGS[2]}"
else
  echo "[错误] 参数不足。运行 ./scripts/pair-cloud.sh --help 查看用法。"
  exit 1
fi

# 自动清理粘贴时可能附带的首尾空白、换行和引号
TICKET="$(printf '%s' "$TICKET" | tr -d '\r\n' | sed -e 's/^[[:space:]"'"'"']*//' -e 's/[[:space:]"'"'"']*$//')"
CLOUD_URL="$(printf '%s' "$CLOUD_URL" | tr -d '\r\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's:/*$::')"
API_KEY="$(printf '%s' "$API_KEY" | tr -d '\r\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"

if [ -z "$TICKET" ] || [ -z "$CLOUD_URL" ] || [ -z "$API_KEY" ]; then
  echo "[错误] 缺少配对所需信息（CLOUD_URL / TICKET / API_KEY）。"
  echo "  请先运行 ./scripts/deploy-cloud.sh，或使用用法 2 显式传入全部参数。"
  exit 1
fi

echo "正在将本机 Mac 配对到你的私有云端工作台: $CLOUD_URL ..."
node "$REPO_DIR/hub/relay-worker.js" --pair "$TICKET" "$API_KEY" "$CLOUD_URL"

if [ "$ENABLE_E2EE" -eq 1 ]; then
  echo ""
  echo "正在为本机与云端中继开启端到端加密（E2EE）..."
  E2EE_OUT="$(node "$REPO_DIR/hub/relay-worker.js" --e2ee-init)"
  echo "$E2EE_OUT"
  echo ""
  echo "  [重要] 请复制上方生成的 E2EE Key，在云端工作台右上角「电脑图标 → 端到端加密（E2EE）」中粘贴保存！"
fi

# 生成并加载 24h 云端中继守护进程
NODE_BIN="$(command -v node)"
NODE_DIR="$(dirname "$NODE_BIN")"
PATH_ENV="${NODE_DIR}:${HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
LOG_DIR="$HOME/Library/Logs/Co_Agents"
PLIST_PATH="$HOME/Library/LaunchAgents/com.coagents.cloud-relay.plist"
mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"

# 记录当前错误日志行数用于启动后增量巡检
ERR_LOG="$LOG_DIR/relay.err.log"
BEFORE_ERR_LINES=0
if [ -f "$ERR_LOG" ]; then
  BEFORE_ERR_LINES="$(wc -l < "$ERR_LOG" | tr -d ' ')"
fi

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.coagents.cloud-relay</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string>
    <string>-i</string>
    <string>${NODE_BIN}</string>
    <string>${REPO_DIR}/hub/relay-worker.js</string>
  </array>
  <key>WorkingDirectory</key><string>${REPO_DIR}/hub</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${PATH_ENV}</string>
    <key>HOME</key><string>${HOME}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>${LOG_DIR}/relay.out.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/relay.err.log</string>
</dict></plist>
EOF

UID_NUM="$(id -u)"
launchctl bootout "gui/${UID_NUM}/com.coagents.cloud-relay" >/dev/null 2>&1 || true
launchctl bootstrap "gui/${UID_NUM}" "$PLIST_PATH"
launchctl kickstart -k "gui/${UID_NUM}/com.coagents.cloud-relay"

echo ""
echo "正在验证云端中继心跳连通性（约 3 秒）..."
sleep 3

RELAY_OK=1
if ! launchctl print "gui/${UID_NUM}/com.coagents.cloud-relay" 2>/dev/null | grep -q "state = running"; then
  RELAY_OK=0
  echo "[警告] com.coagents.cloud-relay 进程未处于 running 状态，请检查日志: $ERR_LOG"
fi

RELAY_CFG="$REPO_DIR/hub/data/relay-config.json"
if [ ! -f "$RELAY_CFG" ]; then
  RELAY_OK=0
  echo "[警告] 未找到配对凭据文件: $RELAY_CFG"
fi

if [ -f "$ERR_LOG" ]; then
  NEW_ERRS="$(tail -n +"$((BEFORE_ERR_LINES + 1))" "$ERR_LOG" 2>/dev/null | grep -iE "error|fail|401|403|400|ECONNREFUSED" || true)"
  if [ -n "$NEW_ERRS" ]; then
    RELAY_OK=0
    echo "[警告] 检测到中继启动日志中有异常输出："
    echo "$NEW_ERRS" | tail -n 8
  fi
fi

echo ""
if [ "$RELAY_OK" -eq 1 ]; then
  echo "[✓] 配对成功，24h 云端中继守护进程已在线并开始上报心跳！"
  echo "  现在刷新你的云端工作台，即可在电脑或手机 5G 下实时操控本机所有 Agent："
  echo "  $CLOUD_URL"
else
  echo "[提示] 配对已写入，但中继守护进程自检有警告。可运行 ./scripts/status.sh 查看详情。"
fi
