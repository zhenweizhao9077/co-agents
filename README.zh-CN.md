# Co_Agents · 本地异构多 Agent 作战室

**零第三方 npm 依赖、控制面零额外 Token 消耗的本地多 Agent 指挥中心。支持手机 PWA 锁屏推送、Telegram、端到端加密云中继与飞书远程拍板。**

[English README](./README.md) · [安全架构](./SECURITY.md) · [Apache-2.0 许可证](./LICENSE)

---

## 核心解决什么问题

多数多 Agent 工具只是并排开多个终端。**Co_Agents** 用约 5 万行纯原生 Node.js 构建了一套**零运行时外部依赖**的本地控制面：

- **全双工原生协议直连**
  直连官方 Claude Code（`stream-json` + `stdio` 权限门禁）、OpenAI Codex（`app-server --stdio`）、Google Antigravity（`agy acp --stdio`）与 DeepSeek，不套高损耗 SDK。

- **T1 / T2 / T3 算力梯队与一键“升舱”**
  T1 负责架构攻坚、T2 负责异构代码审查、T3 在隔离 **Git Worktree** 中并行铺量。二线模型卡壳时，自动蒸馏目标、实时 `git diff`、报错信号与 `.co_agents/REPO_MEMORY.md` 共享记忆移交主力收尾。

- **四档安全护栏 + 4 种手机 5G 远程方式**
  支持 `只读沙盒` / `谨慎询问` / `护栏自动 (Turbo)` / `完全自主` 热切换，并内置防 DNS Rebinding 与反向代理配对鉴权：
  1. **手机 PWA + 原生 Web Push**：配合 Tailscale 或 Cloudflare Tunnel，锁屏直接弹审批通知，无需注册任何 IM 机器人。
  2. **Telegram 机器人**：本机主动长轮询免公网 IP，支持进度卡原地刷新（`🟡 → 🔵 → 🟢`）、话题绑定与按钮一键放行。
  3. **E2EE 端到端加密云中继**：可免费一键部署至 Cloudflare Workers（或单文件 Docker 自托管），云端仅存 AES-256-GCM 密文。
  4. **飞书多智能体卡片矩阵（可选）**：支持 Card 2.0 按钮回调与多机器人分身群聊协同。

---

## 30 秒本地开箱（macOS & Linux）

仅需 **Node.js 20+**（推荐 Node 22+），无需 `npm install`：

```bash
git clone https://github.com/zhenweizhao9077/co-agents.git
cd co-agents
bash setup.sh --local-only
```

脚本会自动扫描本机已安装的 `claude`、`codex`、`agy`、`dsh`，生成 `hub/config.json`（默认安全绑定 `127.0.0.1:3210`），并按系统注册 `launchd` 或 `systemd --user` 后台服务。

---

## 手机 5G 远程接入（按需任选）

- **方式 1：免 IM 手机主屏 PWA + Web Push**
  运行 `./scripts/expose-https.sh tailscale`（或 `cloudflare`），手机打开带 `?token=<pairToken>` 的 HTTPS 链接并添加到主屏幕，点击开启通知即可。

- **方式 2：Telegram 交互机器人**
  找 `@BotFather` 创建 Bot，填入 `hub/config.json` 的 `telegram.botToken` 并设为 `enabled: true`。重启后对 Bot 发送 `/pair <你的pairToken>` 即可完成主人绑定。

- **方式 3：Cloudflare Workers / Docker 端到端加密中继**
  进入 `cloud-relay-worker/` 运行 `npm run deploy:cf`（或 `node cloud-relay-worker/node-server.mjs`），拿到一次性配对票据后执行：
  ```bash
  ./scripts/pair-cloud.sh <中继URL> <票据> <API_KEY> --e2ee
  ```

---

## 回归测试与开源自检

```bash
npm run verify:oss
npm test
```
