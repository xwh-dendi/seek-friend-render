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

### 方案 A：Render 手动创建 Web Service（推荐）

**不要用 `New + → Blueprint`**。Blueprint 能创建付费资源（默认 `plan` 为付费 Starter），Render 会在 Apply 前做支付方式预校验，因此该入口常要求先绑卡——这与 `render.yaml` 里写没写 `plan: free` 无关。官方文档写明「免费 Web Service 无需信用卡」，走 Web Service 入口即可：

1. 代码推到 GitHub / GitLab / Bitbucket
2. Render Dashboard → **New + → Web Service**（不要选 Blueprint / Postgres / Key Value）
3. 选仓库与分支，按表填写：

| 配置项 | 值 |
|---|---|
| Name | `seek-friend` |
| Region | `Singapore` |
| Runtime | `Node` |
| Build Command | `npm install` |
| Start Command | `npm start` |
| **Instance Type** | **Free** ← 关键，别留 Starter |
| Health Check Path | `/healthz` |
| 环境变量 | 无需填写（`PORT` 由 Render 自动注入 10000，代码已读 `process.env.PORT`） |

4. 点 Create Web Service，等构建完打开 `https://seek-friend-xxxx.onrender.com`

> 若列表里看不到仓库，去 GitHub → Settings → Applications → Render 放开仓库访问范围；也可把仓库设为 Public，创建时选 **Public Git Repository** 直接粘贴地址，跳过 GitHub 授权（代价是没有 push 自动部署）。

### 方案 B：Koyeb（账号被反滥用判定时兜底）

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
