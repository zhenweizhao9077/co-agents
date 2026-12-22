#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${CO_AGENTS_PORT:-3210}"
if [ -f "$REPO_DIR/hub/config.json" ]; then
  CFG_PORT="$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).port||"")}catch{}' "$REPO_DIR/hub/config.json")"
  [ -n "$CFG_PORT" ] && PORT="$CFG_PORT"
fi
UID_NUM="$(id -u)"

echo "============================================================"
echo "  Co_Agents 运行状态全景诊断"
echo "============================================================"
echo ""
echo "1) macOS 24h 守护进程 (launchd)："
for label in com.coagents.hub com.coagents.cloud-relay; do
  INFO="$(launchctl print "gui/${UID_NUM}/${label}" 2>/dev/null || true)"
  if [ -n "$INFO" ]; then
    STATE="$(printf '%s\n' "$INFO" | awk -F' = ' '/state = /{print $2; exit}')"
    PID="$(printf '%s\n' "$INFO" | awk -F' = ' '/pid = /{print $2; exit}')"
    echo "  [✓] ${label}: ${STATE:-loaded}${PID:+ (PID ${PID})}"
  else
    echo "  [ ] ${label}: 未加载"
  fi
done

echo ""
echo "2) 本地 Hub API (http://127.0.0.1:${PORT})："
TMP_BOOT="$(mktemp)"
if curl -fsS "http://127.0.0.1:${PORT}/api/bootstrap" >"$TMP_BOOT" 2>/dev/null; then
  node - "$TMP_BOOT" "$REPO_DIR/hub/data/relay-config.json" "$REPO_DIR/.cloud-deploy/latest.json" <<'NODE_EOF'
const fs = require('fs');
const path = require('path');
const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const relayCfgPath = process.argv[3];
const deployMetaPath = process.argv[4];

console.log(`  [✓] HTTP 200 OK · 会话总数: ${(d.threads || []).length} · 待你决策 (Needs you): ${(d.needsYou || []).length}`);
if (d.network?.localUrl) console.log(`  • 本机地址:   ${d.network.localUrl}`);
if (d.network?.lanUrl) console.log(`  • 局域网地址: ${d.network.lanUrl}`);

console.log('\n3) 本机接入 Agent 与状态：');
for (const a of (d.agents || [])) {
  console.log(`  • ${a.name} (${a.sub}) [${a.type}]: ${a.status}`);
}

const active = (d.threads || []).filter(t => t.status !== 'idle');
if (active.length) {
  console.log('\n  进行中 / 待确认会话：');
  for (const t of active.slice(0, 8)) {
    console.log(`    * [${t.status}] ${t.title} — ${String(t.preview || '').slice(0, 60)}`);
  }
}

console.log('\n4) 配额监控 (Quota) / 定时 Bots / 空闲休眠：');
const quotas = Array.isArray(d.quota) ? d.quota : [];
if (quotas.length) {
  for (const q of quotas) {
    const label = q.name || q.agentId || q.provider;
    let info = q.status || 'ok';
    if (typeof q.usedPct === 'number') {
      const win = Array.isArray(q.windows) && q.windows[0]?.label ? ` (${q.windows[0].label})` : '';
      info = `已用 ${Math.round(q.usedPct)}%${win} [${q.status || 'ok'}]`;
    } else if (q.detail) {
      info = `${info} · ${q.detail}`;
    }
    console.log(`  • 配额 [${label}]: ${info}`);
  }
} else {
  console.log('  • 配额监控: 暂无用量采样（执行任务后自动零 Token 记录）');
}
const bots = Array.isArray(d.bots) ? d.bots : [];
console.log(`  • 定时 Bots: ${bots.length} 个（启用: ${bots.filter(b => b.enabled !== false).length}）`);
if (d.hibernation) {
  console.log(`  • 空闲安全休眠: ${d.hibernation.enabled ? `已启用 (空闲 ${d.hibernation.idleMinutes} 分钟)` : '已关闭'}`);
}

console.log('\n5) War Room / Token 经济 / 跨 Agent 共享记忆：');
const warRoom = d.warRoom || {};
console.log(`  • 作战室: 指挥官=${warRoom.commanderAgentId || '未设置'} · 自动拆解=${warRoom.autoTriage === false ? '关闭' : '开启'} · DSH 额度保护=${warRoom.protectDshQuota === false ? '关闭' : '开启'}`);
console.log(`  • 协作小队: ${Array.isArray(d.squads) ? d.squads.length : 0} 个 · 四级审批策略: ${Array.isArray(d.approvalLevels) ? d.approvalLevels.length : 0} 级`);
const economy = d.tokenEconomy || {};
const compactTokens = value => new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(value) || 0);
if (economy.today || economy.totals) {
  console.log(`  • Token 今日: ${compactTokens(economy.today?.totalTokens)} · 净消耗 ${compactTokens(economy.today?.netTokens)} · Cache 命中 ${Number(economy.today?.cacheHitPct) || 0}%`);
  console.log(`  • Token 累计: ${compactTokens(economy.totals?.totalTokens)} · T3 分流 ${Number(economy.totals?.t3OffloadPct) || 0}% · SOTA 净耗 ${compactTokens(economy.totals?.sotaNetTokens)}`);
} else {
  console.log('  • Token 经济: 暂无采样（执行任务后自动记录）');
}
const workspace = typeof d.defaultWorkspace === 'string' ? d.defaultWorkspace : '';
const memoryPath = workspace ? path.join(workspace, '.co_agents', 'REPO_MEMORY.md') : '';
if (memoryPath && fs.existsSync(memoryPath)) {
  const markdown = fs.readFileSync(memoryPath, 'utf8');
  const factCount = (markdown.match(/^\s*-\s+/gm) || []).length;
  console.log(`  • 共享记忆: ${factCount} 条有效/历史条目（${memoryPath}）`);
} else {
  console.log('  • 共享记忆: 当前默认工作区尚未创建 .co_agents/REPO_MEMORY.md');
}

console.log('\n6) 专属云端中继 & 端到端加密 (E2EE)：');
let relayCfg = null;
let deployMeta = null;
try { if (fs.existsSync(relayCfgPath)) relayCfg = JSON.parse(fs.readFileSync(relayCfgPath, 'utf8')); } catch {}
try { if (fs.existsSync(deployMetaPath)) deployMeta = JSON.parse(fs.readFileSync(deployMetaPath, 'utf8')); } catch {}

if (relayCfg?.cloudBaseUrl) {
  console.log(`  [✓] 已配对云端工作台: ${relayCfg.cloudBaseUrl}`);
  console.log(`  • 机器标识: ${relayCfg.machineName || relayCfg.machineId || 'unknown'}`);
} else if (deployMeta?.onlineUrl) {
  console.log(`  [!] 云端工作台已发布 (${deployMeta.onlineUrl})，尚未配对本机`);
  console.log('      运行: ./scripts/pair-cloud.sh <配对票据>');
} else {
  console.log('  [ ] 尚未部署个人云端工作台（可运行 ./setup.sh --with-cloud 一键开通）');
}

const e2ee = d.e2ee || { enabled: Boolean(relayCfg?.e2eeKey) };
console.log(`  • 端到端加密 (E2EE): ${e2ee.enabled ? `已开启 (指纹: ${e2ee.fingerprint || 'active'})` : '未开启（默认兼容明文模式，可随时用 --e2ee 开启）'}`);

console.log('\n7) 飞书交互生态 & 多 Agent 智能体矩阵：');
const lk = d.lark || { enabled: false };
if (lk.enabled) {
  const agentBots = (lk.profiles || []).filter(p => p.role === 'agent');
  const cbText = !lk.cardCallbacksEnabled
    ? '已关闭'
    : (lk.cardCallbacksReady ? '已就绪' : '待在飞书后台开启回调订阅');
  console.log(`  [✓] 飞书交互桥接在线 · 活跃长连接消费者: ${lk.activeConsumers || 0} · 卡片按钮回调: ${cbText}`);
  console.log(`  • Owner 安全护栏: ${lk.ownerProtected ? '已锁定本机主人' : '等待首次私聊或 whoami 自动锁定'}`);
  console.log(`  • 绑定话题会话: ${lk.boundThreads || 0} · 绑定协作群: ${lk.boundGroups || 0}`);
  for (const h of (lk.setupHints || [])) {
    console.log(`  • [提示] ${h}`);
  }
  if (agentBots.length) {
    console.log(`  • 已挂载独立 Agent 飞书分身 (${agentBots.length} 个)：`);
    for (const b of agentBots) {
      console.log(`      - ${b.botName} (${b.agentId}) · profile=${b.profile} · 模式=${b.mentionMode}`);
    }
  } else {
    console.log('  • 当前为单总管模式（按需运行 ./scripts/add-lark-agent.sh 可为常用 Agent 绑定独立飞书分身）');
  }
} else {
  console.log('  [ ] 飞书交互生态未开启（登录 lark-cli 后运行 ./setup.sh 即可自动启用）');
}
NODE_EOF
else
  echo "  [✗] http://127.0.0.1:${PORT} 无响应"
  echo "      请运行 ./setup.sh 启动服务，或查看日志: $REPO_DIR/hub/data/hub.err.log"
fi
rm -f "$TMP_BOOT"
