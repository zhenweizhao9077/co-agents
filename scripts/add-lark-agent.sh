#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG_PATH="$REPO_DIR/hub/config.json"
LARK_CLI="${LARK_CLI_PATH:-$(command -v lark-cli 2>/dev/null || echo "$HOME/.local/bin/lark-cli")}"

AGENT_ID=""
PROFILE_NAME=""
BOT_NAME=""
MENTION_MODE="ambient"
ROLE_TEXT=""
NO_RESTART=0

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE_NAME="${2:-}"; shift 2 ;;
    --name|--bot-name) BOT_NAME="${2:-}"; shift 2 ;;
    --mention-mode) MENTION_MODE="${2:-ambient}"; shift 2 ;;
    --role) ROLE_TEXT="${2:-}"; shift 2 ;;
    --no-restart) NO_RESTART=1; shift ;;
    -h|--help)
      cat <<'EOF'
Co_Agents 一键添加本地 Agent 专属飞书智能体分身向导

用法:
  ./scripts/add-lark-agent.sh [agentId] [选项]

示例:
  ./scripts/add-lark-agent.sh                      # 交互式选择要绑定分身的本地 Agent
  ./scripts/add-lark-agent.sh dsh                  # 为 DeepSeek Harness 创建专属飞书分身
  ./scripts/add-lark-agent.sh codex-worker --role "专注后端代码实现与单测"

选项:
  --profile <name>         指定或新建 lark-cli profile 名称（默认: co-<agentId>）
  --bot-name <name>        飞书群内匹配用的机器人显示名（默认使用 Agent 名称）
  --mention-mode <mode>    群内触发策略: always|topic|ambient|never（默认: ambient）
  --role <text>            可选：给该分身设置默认人设职责
  --no-restart             仅写入 hub/config.json，不重启 com.coagents.hub
  -h, --help               显示帮助信息
EOF
      exit 0
      ;;
    -*)
      echo "[错误] 未知选项: $1（使用 --help 查看用法）"
      exit 1
      ;;
    *)
      if [ -z "$AGENT_ID" ]; then
        AGENT_ID="$1"
      fi
      shift
      ;;
  esac
done

if [ ! -f "$CONFIG_PATH" ]; then
  echo "[错误] 未找到 $CONFIG_PATH，请先运行 ./setup.sh 完成基础初始化。"
  exit 1
fi

if [ ! -x "$LARK_CLI" ]; then
  echo "[错误] 未找到 lark-cli，请先安装并登录 lark-cli 后再配置飞书分身。"
  exit 1
fi

# 交互式选择本地 Agent
if [ -z "$AGENT_ID" ]; then
  if [ ! -t 0 ]; then
    echo "[错误] 非交互模式下请显式传入 agentId，例如: ./scripts/add-lark-agent.sh dsh"
    exit 1
  fi
  echo "============================================================"
  echo "  为本机 Agent 添加专属飞书智能体分身（扫码约 1 分钟）"
  echo "============================================================"
  AGENT_LIST="$(node - "$CONFIG_PATH" <<'NODE_EOF'
const fs = require('fs');
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const agents = (cfg.agents || []).filter(a => a.enabled !== false);
agents.forEach((a, i) => {
  const existing = cfg.lark?.agentProfiles?.[a.id] || a.larkProfile || '';
  const tag = existing ? ` [已绑定: ${typeof existing === 'string' ? existing : existing.profile}]` : '';
  console.log(`${i + 1}|${a.id}|${a.name} (${a.sub})${tag}`);
});
NODE_EOF
)"
  if [ -z "$AGENT_LIST" ]; then
    echo "[错误] hub/config.json 中没有已启用的 Agent。"
    exit 1
  fi
  echo ""
  echo "当前本机已启用的 Agent："
  while IFS='|' read -r idx aid label; do
    echo "  [${idx}] ${label}  (${aid})"
  done <<< "$AGENT_LIST"
  echo ""
  printf "请输入要创建专属飞书分身的编号（按 Ctrl+C 取消）: "
  read -r PICK_IDX
  AGENT_ID="$(printf '%s\n' "$AGENT_LIST" | awk -F'|' -v n="$PICK_IDX" '$1==n {print $2; exit}')"
  if [ -z "$AGENT_ID" ]; then
    echo "[错误] 无效编号: $PICK_IDX"
    exit 1
  fi
fi

# 读取目标 Agent 信息
AGENT_NAME="$(node - "$CONFIG_PATH" "$AGENT_ID" <<'NODE_EOF'
const fs = require('fs');
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const a = (cfg.agents || []).find(x => x.id === process.argv[3]);
if (!a) process.exit(1);
console.log(a.name || a.id);
NODE_EOF
)" || {
  echo "[错误] hub/config.json 中未找到 Agent: $AGENT_ID"
  exit 1
}

[ -z "$PROFILE_NAME" ] && PROFILE_NAME="co-${AGENT_ID}"
[ -z "$BOT_NAME" ] && BOT_NAME="$AGENT_NAME"

echo ""
echo "目标 Agent:  ${AGENT_NAME} (${AGENT_ID})"
echo "Profile 名:  ${PROFILE_NAME}"
echo "触发策略:    ${MENTION_MODE}"

# 检查该 profile 是否已存在
PROFILE_EXISTS="$(node - "$("$LARK_CLI" profile list 2>/dev/null || echo '[]')" "$PROFILE_NAME" <<'NODE_EOF'
try {
  const list = JSON.parse(process.argv[2]);
  const found = Array.isArray(list) && list.some(p => p.name === process.argv[3]);
  console.log(found ? 'yes' : 'no');
} catch { console.log('no'); }
NODE_EOF
)"

if [ "$PROFILE_EXISTS" != "yes" ]; then
  echo ""
  echo "=== 步骤 1/2：通过飞书官方向导创建专属机器人应用 (${PROFILE_NAME}) ==="
  echo "  即将打开飞书扫码/授权页，请用本人飞书确认创建机器人「${BOT_NAME}」..."
  "$LARK_CLI" config init --new --name "$PROFILE_NAME" --force-init
else
  echo ""
  echo "[✓] 复用已有 lark-cli Profile: ${PROFILE_NAME}"
fi

# 读取新 profile 的 appId 与 Owner openId
WHOAMI_JSON="$("$LARK_CLI" --profile "$PROFILE_NAME" whoami 2>/dev/null || echo '{}')"
META_LINES="$(node - "$WHOAMI_JSON" <<'NODE_EOF'
let appId = '', ownerId = '';
try {
  const d = JSON.parse(process.argv[2]);
  appId = String(d.appId || '');
  ownerId = String(d.onBehalfOf?.openId || '');
} catch {}
console.log(appId);
console.log(ownerId);
NODE_EOF
)"
APP_ID="$(printf '%s\n' "$META_LINES" | sed -n '1p')"
OWNER_ID="$(printf '%s\n' "$META_LINES" | sed -n '2p')"

echo ""
echo "=== 步骤 2/2：写入 hub/config.json 并接入多智能体飞书矩阵 ==="
node - "$CONFIG_PATH" "$AGENT_ID" "$PROFILE_NAME" "$APP_ID" "$BOT_NAME" "$MENTION_MODE" "$ROLE_TEXT" "$OWNER_ID" "$LARK_CLI" <<'NODE_EOF'
const fs = require('fs');
const [configPath, agentId, profileName, appId, botName, mentionMode, roleText, ownerId, larkCli] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
cfg.lark = cfg.lark && typeof cfg.lark === 'object' ? cfg.lark : {};
cfg.lark.enabled = true;
if (!cfg.lark.cliPath && larkCli) cfg.lark.cliPath = larkCli;
if (ownerId && !cfg.lark.ownerOpenId) cfg.lark.ownerOpenId = ownerId;
cfg.lark.cardCallbacks = cfg.lark.cardCallbacks !== false;
cfg.lark.agentProfiles = cfg.lark.agentProfiles && typeof cfg.lark.agentProfiles === 'object'
  ? cfg.lark.agentProfiles
  : {};
cfg.lark.agentProfiles[agentId] = {
  profile: profileName,
  ...(appId ? { appId } : {}),
  botName,
  mentionMode,
  ...(roleText ? { role: roleText } : {})
};
fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
NODE_EOF

echo "[✓] 已将 ${AGENT_NAME} (${AGENT_ID}) 绑定到飞书分身 Profile「${PROFILE_NAME}」${APP_ID:+ (AppID: ${APP_ID})}"

if [ "$NO_RESTART" -eq 0 ] && [ "$(uname -s)" = "Darwin" ]; then
  UID_NUM="$(id -u)"
  if launchctl print "gui/${UID_NUM}/com.coagents.hub" >/dev/null 2>&1; then
    launchctl kickstart -k "gui/${UID_NUM}/com.coagents.hub"
    echo "[✓] 已重启 com.coagents.hub，新分身已自动上线监听飞书消息与卡片回调"
  fi
fi

echo ""
echo "============================================================"
echo "  最后确认（一次性后台检查，30 秒）："
echo "  1) 如需在群聊点按钮一键审批，请确认飞书开放平台该应用的："
echo "     「事件与回调」→ 订阅事件 im.message.receive_v1 + 开启回调 card.action.trigger（长连接模式）"
echo "  2) 现在你可以在飞书里："
echo "     • 直接私聊「${BOT_NAME}」与本机 ${AGENT_NAME} 对话"
echo "     • 把多个 Agent 分身拉进同一个飞书话题群，或对总管发 /g 协作群名 --agents ${AGENT_ID}"
echo "============================================================"
