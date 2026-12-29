# seek-friend

5 人「找朋友 / 80 分」手机 Web 版。单进程 Node.js（Express + `ws`），页面、健康检查与 WebSocket 同源；房间与牌局全部在内存，**无数据库、无持久化**，适配免费托管层。前端零构建原生 HTML/CSS/JS，兼容 iOS Safari 与安卓浏览器。

## 本地运行

```bash
npm install
npm start          # 默认 http://localhost:10000
npm test           # 引擎单测
npm run smoke      # 5 真人联机端到端
npm run smoke bot  # 1 真人 + 4 机器人
```

手机同局域网访问 `http://<电脑IP>:10000`。房间号可分享，链接支持 `?room=XXXX` 直接加入。

## 部署（不需要银行卡）

> **Render 当前账号不可用**：点 `Deploy Web Service` 仍被要求 `Add card`，这是账号级 billing/反滥用校验（官方宣称免费层无需卡，但部分新账号会被要求 $1 预授权验证）。换 Blueprint、换 Compute 档位、换浏览器、改用 CLI 都无法绕过，唯一在 Render 内继续的办法是绑卡或联系 support 解除。**不要在 Render 上继续耗**，直接用下面两个确定免卡的路径。

### 方案 0：Cloudflare Quick Tunnel（零账号、零银行卡、立刻可用，推荐先验证）

一条命令把本机服务发布成公网 HTTPS 地址：**不需要注册任何账号、不需要域名、不需要银行卡**，官方明确 Quick Tunnel 下 **WebSockets work normally**（只是不支持 SSE，本项目用的是 WebSocket）。前端会自动根据 `https` 走 `wss` 同源连 `/ws`。

> 要给**其他服务**也配 Quick Tunnel，看独立的通用文档：[docs/cloudflare-quick-tunnel.md](docs/cloudflare-quick-tunnel.md)（原理与边界、安装、原生参数表、可复用 `scripts/tunnel.js` 接入步骤、应用侧适配清单、429、验收清单、故障速查）。

```bash
# 1. 安装 cloudflared（Windows，用 winget；本机已确认有 winget v1.30.320）
winget install --id Cloudflare.cloudflared

# 2. 终端 A：启动游戏服务
npm start

# 3. 终端 B：开隧道（等价于 npm run tunnel）
cloudflared tunnel --url http://localhost:10000
```

终端 B 会打印 `https://xxxx-yyyy.trycloudflare.com`，手机（iOS Safari / 安卓浏览器）直接打开即可，房间号或 `?room=XXXX` 链接可分享给朋友。

- 想限制谁能访问（cloudflared 2026.9.3+）：`cloudflared tunnel --url http://localhost:10000 --allowed-mail you@example.com`，访客用邮箱 PIN 验证，双方都不需要 Cloudflare 账号。
- **`npm run tunnel` 自带 429 自动重试**（`scripts/tunnel.js`）：最多 5 次，退避间隔 15s / 25s / 45s / 85s / 120s（参考 cf-tunnel 的成熟做法，连续猛重试反而更易被限流）；通过 `--metrics` 的 `/quicktunnel` 端点读取 hostname，成功后打印公网地址并保持隧道进程。若撞上**持续限流窗口**（5 次全 429，社区有约 2 小时案例），改跑 **`npm run tunnel:wait`** 挂机等待，默认 120 分钟内每 120s 申请一次，窗口恢复即自动建隧道；期间别反复手敲原生命令（无重试且会延长窗口）。`npm run tunnel:check` 只检查 cloudflared 路径与版本。环境变量：`TUNNEL_URL`、`TUNNEL_PORT`、`TUNNEL_PROTOCOL`、`TUNNEL_MAX_RETRY`、`TUNNEL_WAIT_MINUTES`、`TUNNEL_METRICS_PORT`、`TUNNEL_ALLOWED_MAIL`、`CLOUDFLARED`。
- **429 有两种，别混为一谈**：
  1. **provisioning 429**（`quick tunnel provisioning failed with status 429`）：发生在**申请隧道域名时**，此时隧道还没建立，只影响「开隧道这一步」，**不影响已运行游戏的任何功能**。Cloudflare 官方已知的间歇性限流，2026 年 12 月社区多起报告，GitHub Actions 场景约 **15–25% 的运行**会撞上；有人遇到持续约 2 小时的窗口、间隔 54 分钟重试仍失败。官方未公布精确配额/速率，与协议 QUIC/http2 无关，`--protocol http2` 无效，重试脚本已覆盖。
  2. **运行中 429**（边缘侧）：文档写明每条 Quick Tunnel 最多 **200 个并发请求**，超过由边缘直接返回 429 而不转发到源站。5 人牌局的并发量远低于此；实测连续 40 次 + 20 并发请求全部 200、零 429。理论上超限时表现为个别静态资源加载失败，不会损坏牌局状态（状态全在服务端内存，前端有断线重连）。
- 代价：电脑要常开；每次重启隧道 URL 随机变化（无 uptime 保证，官方定位为调试/分享用途）；国内访问 Cloudflare 边缘偶发不稳定。
- 若当前终端提示找不到 `cloudflared`：winget 的 MSI 装在 `C:\Program Files (x86)\cloudflared\cloudflared.exe`，新开一个终端刷新 PATH 即可；Git Bash 里可直接用绝对路径 `"/c/Program Files (x86)/cloudflared/cloudflared.exe" tunnel --no-autoupdate --url http://localhost:10000`。
- 实测（2026-12-27）：`https://*.trycloudflare.com` 下 `/`、`/healthz`、`/app.js`、`/style.css` 全 200，`wss://.../ws` 握手成功并收到 `lobby`；连续 40 次 + 20 并发请求全部 200、零 429；**经公网打完完整一局**：20 墩、`DEFENDER_WIN`、闲家 115 / 庄家 95 / 底牌 10×2，协议覆盖 `play=20 trickEnd=20 partner=1 trump=1`，且「再来一局」回到 WAITING 通过。即方案 0 **功能完整，能正常玩完整局**，限制只在可用性（电脑常开、URL 重启变化、无 SLA、偶发 429），不在功能。
- 复用远端完整局验证：`SMOKE_URL=wss://<你的隧道域名>/ws npm run smoke bot`（`test/smoke.js` 支持 `SMOKE_URL` 远端模式，不启动本地服务，1 真人 + 4 机器人打完整局）。
- 备选 `localhost.run`（`ssh -R 80:localhost:10000 nokey@localhost.run`）能拿到 `*.app.lhr.life` 链接，但国内 DNS 污染/代理握手失败，本机验证不通过。

### 方案 A：Render 手动创建 Web Service（该账号不可用，留作参考）

**不要用 `New + → Blueprint`**。Blueprint 能创建付费资源（默认 `plan` 为付费 Starter），Render 会在 Apply 前做支付方式预校验，因此该入口常要求先绑卡——这与 `render.yaml` 里写没写 `plan: free` 无关。官方文档写明「免费 Web Service 无需信用卡」，走 Web Service 入口即可。

⚠️ **创建是两步**：`/web/new` 第一屏只有**仓库列表**，看不到任何配置字段是正常的。选中仓库点 **Connect** 后，「the rest of the creation form appears」，配置表单才展开。

1. 代码推到 GitHub / GitLab / Bitbucket
2. Dashboard → **+ New → Web Service** → 第一屏选仓库 → 点 **Connect**
3. 展开的表单按**实际标签**填写（下列为 2026 版 Dashboard 字段名，不是 Blueprint/CLI 的 `runtime`/`plan`）：

| 表单实际字段 | 值 | 说明 |
|---|---|---|
| Name | `seek-friend` | 表单顶部，决定 `onrender.com` 子域名 |
| Branch | `main` | |
| Root Directory | 留空 | 非 monorepo |
| **Language** | `Node` | 即 Blueprint 里的 `runtime: node` |
| Build Command | `npm install` | |
| Start Command | `npm start` | |
| **Compute** | **Free** ← 关键 | 即 Blueprint 里的 `plan: free`；同页还有 `Starter 512MB $7/mo`、`Standard`、`Pro`，默认可能停在付费档，选错就会要求绑卡 |
| Environment Variables | 留空 | `PORT` 自动注入 10000，代码已读 `process.env.PORT` |
| Region | 有则选 `Singapore`，没有就留默认 | 部分版本表单不显示该字段，不影响 |

4. 底部点 **Deploy**，等日志出现 `==> Your service is live 🎉`，打开 `https://seek-friend-xxxx.onrender.com`

> Dashboard 创建表单里**没有** `Instance Type`、`Runtime`、`Health Check Path` 这些字段（前两个是旧版/Blueprint 术语，第三个不在创建表单）。健康检查默认是 TCP 探测 10000 端口，已足够；要用 `/healthz` 的 HTTP 检查，创建后到服务 **Settings → Health Checks → Edit** 填 `/healthz`。
>
> 若列表里看不到仓库，去 GitHub → Settings → Applications → Render 放开仓库访问范围；也可把仓库设为 Public，直接粘贴公开仓库地址，跳过 Git 授权（代价是没有 push 自动部署）。

### 方案 A′：Render CLI（命令行，可控性最好）

不想在 UI 里找字段，可用官方 CLI 明确指定 `--plan free`：

```bash
render services create \
  --name seek-friend \
  --type web_service \
  --runtime node \
  --plan free \
  --region singapore \
  --repo https://github.com/<you>/seek-friend \
  --branch main \
  --build-command "npm install" \
  --start-command "npm start" \
  --output json
```

首次使用需 `render login`（浏览器授权）。`--repo` 用公开仓库或已连接 Git credential 的私有仓库。

### 方案 B：Koyeb 云托管（免卡，推荐正式使用）

个别新 Render 账号连 Web Service 入口也会被要求绑卡做 $1 预授权验证，这是账号级风控，换浏览器无效。此时改用 Koyeb：免费 512MB / 0.1 vCPU、**无需信用卡**、原生支持 WebSocket 常驻连接。

1. koyeb.com 用 GitHub 注册 → **Create Web Service** → GitHub → 选仓库
2. 配置：

| 配置项 | 值 |
|---|---|
| Builder | `Dockerfile`（仓库根目录 `Dockerfile`） |
| Instance type | `Free` |
| Region | `Frankfurt` / `Washington, D.C.` |
| Exposed port | `8000`，Public，HTTP，Path `/` |
| Health check | `/healthz` |
| 环境变量 | 无需（`PORT` 自动设为最低暴露端口 8000） |

3. Deploy，访问 `https://<app>.koyeb.app`

`Dockerfile` 已随项目提供，同样适用于其他支持 Docker 的免费平台。

### 方案 C：Render Static Site（免卡，但**本项目不适用**）

官方确认 Static Site 免费部署、且创建时**不选择 compute plan**（`render.com/docs/free`），因此不做 billing 校验——这就是它不弹 `Add card` 的原因。但官方同时写明：Static Site 适用于「entirely static content (mostly HTML/CSS/JS)」，运行任何服务端代码要选 Web Service。

本项目是 Express + `ws` 单进程，`public/app.js` 同源连 `location.host + '/ws'`，房间 / 牌局 / 机器人全在服务端内存。实测**仅发布 `public/`**：`/`、`/app.js` 200，`/healthz`、`/api/rooms`、`/ws` 均 404，WebSocket 报 `Unexpected server response: 404` → **页面能打开，但游戏完全跑不起来**。

要借助 Static Site 必须二选一，且成本都高于方案 0 / B：

| 路径 | 改动 | 遗留问题 |
|---|---|---|
| 静态前端 + 独立后端 | `app.js` 的 `wss` 改为指向固定后端域名，处理 CORS / 混合内容 | 后端仍要找免卡且支持 WebSocket 的托管（Koyeb / Cloudflare Workers DO），等于两次部署，后端问题没解决 |
| 引擎整体搬进浏览器做 P2P | `src/*.js`（CommonJS）打包进前端，5 人用 WebRTC DataChannel 同步，权威判定下放到客户端 | 仍需信令服务；破坏「零构建」约束；无权威规则 / 防作弊，等于重写 |

### 免费层共同限制

- 闲置会休眠（Render 15 分钟 / Koyeb 1 小时），冷启动约 1 分钟；**休眠即内存房间全部清空**，醒来后需要重新建房。前端带 20s 心跳与断线自动重连，但重连只能回到大厅。
- Render 每月 750 免费实例小时、Hobby 5GB 带宽 / 500 构建分钟；超额且无支付方式时服务暂停到下月，不会扣费。
- 单实例、无持久化磁盘——与本项目「纯内存无数据库」的设计正好匹配。

## 目录

| 文件 | 作用 |
|---|---|
| `src/cards.js` / `judge.js` / `scoreboard.js` | 双副牌 108 张、牌型判定与跟牌规则、抠底×2 与 80 分记分 |
| `src/game.js` | 完整状态机 + 每玩家定向状态视图 |
| `src/server.js` | 消息协议、机器人/超时/断线调度、僵尸房回收、静态托管 |
| `public/` | 手机 Web 界面（零构建） |
| `render.yaml` | 可选 Blueprint，供已绑卡账号一键部署 |
| `Dockerfile` / `.dockerignore` | 免 Blueprint 的容器化部署 |
| `test/` | 引擎单测与端到端冒烟 |
