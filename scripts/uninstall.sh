#!/usr/bin/env bash
set -euo pipefail

UID_NUM="$(id -u)"

echo "正在停止并移除 Co_Agents launchd 守护进程（不会删除你的任何 Agent 会话数据）..."

for label in com.coagents.hub com.coagents.cloud-relay; do
  plist="$HOME/Library/LaunchAgents/${label}.plist"
  launchctl bootout "gui/${UID_NUM}/${label}" >/dev/null 2>&1 || true
  if [ -f "$plist" ]; then
    rm -f "$plist"
    echo "  [✓] 已移除 $plist"
  fi
done

echo "完成。如需重新启用，再次运行 ./setup.sh 即可。"
