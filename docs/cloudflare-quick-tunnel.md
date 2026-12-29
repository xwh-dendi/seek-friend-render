# Cloudflare Quick Tunnel 通用配置说明

> 目的：把**任意本机服务**（任意语言 / 框架，HTTP、WebSocket 均可）用一条命令发布成公网 HTTPS 地址。
> 零账号、零域名、零银行卡、零配置文件。本文档与具体项目无关，可直接复制到其他项目复用。
> 编写 / 实测日期：2026-12-27（cloudflared 2026.12.2，Windows + Git Bash）

---

## 0. 原理与边界

`cloudflared tunnel --url <源站>` 会向 Cloudflare 申请一个**临时随机域名** `https://<随机词>.trycloudflare.com`，并在本机建立一条出站加密连接到 Cloudflare 边缘；公网请求经边缘转发到你的源站。因为连接是**出站**的，不需要公网 IP、不需要路由器端口映射、不需要防火墙放行入站。

与 Named Tunnel（正式隧道）的区别：

| | Quick Tunnel（本文） | Named Tunnel |
|---|---|---|
| Cloudflare 账号 | **不需要** | 需要（`cloudflared tunnel login`） |
| 自有域名 / DNS | **不需要** | 需要 |
| 公网地址 | 每次随机 `*.trycloudflare.com` | 固定自有域名 |
| 配置文件 `config.yml` / cert.pem | 无 | 需要 |
| 银行卡 | 不需要 | 免费额度内不需要，但需账号 |
| 定位 | 临时分享、真机调试、演示 | 长期稳定对外服务 |

**能用的**：HTTP / HTTPS 源站、WebSocket（官方明确 Quick Tunnel 下 **WebSockets work normally**）、静态资源、REST API、Webhook 回调。
**不能用的**：**SSE（Server-Sent Events）不支持**；不能指定子域名；无 uptime / SLA 保证；官方定位为调试与分享用途。

---

## 1. 前置条件与安装

**前置**：一个正在本机监听的服务；本机可出网到 Cloudflare 边缘（默认 QUIC/UDP 7844，或 HTTP2/TCP 443）。

```bash
# Windows（winget）
winget install --id Cloudflare.cloudflared --accept-package-agreements --accept-source-agreements

# macOS
brew install cloudflare/cloudflare/cloudflared

# Linux（Debian/Ubuntu，官方源）或直接从 GitHub Releases 下载二进制
# https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64

cloudflared --version          # 本机实测 2026.12.2
```

**Windows 路径坑**：winget 的 MSI 装在 `C:\Program Files (x86)\cloudflared\cloudflared.exe`，安装后**当前已开的 Git Bash 终端不会有新 PATH**，新开一个终端即可。临时可直接用绝对路径：

```bash
"/c/Program Files (x86)/cloudflared/cloudflared.exe" --version
```

> `--allowed-mail`（邮箱 PIN 限制访客）需要 cloudflared 2026.9.3+。

---

## 2. 最小可用三步（通用，任何服务）

```bash
# 终端 A：启动你的服务，监听本机端口 P（例如 3000 / 8080 / 10000）
python -m http.server 8080        # 或 npm start / go run . / java -jar ... 任意

# 终端 B：开隧道
cloudflared tunnel --no-autoupdate --url http://localhost:8080
```

终端 B 打印 `https://xxxx-yyyy.trycloudflare.com` 即可从手机 / 任意网络访问。终止隧道用 `Ctrl+C`，服务本身不用停。

**推荐加 `--metrics`**，可用程序稳定读取域名（比抓日志可靠）：

```bash
cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:20242 --url http://localhost:8080
curl -s http://127.0.0.1:20242/quicktunnel
# {"hostname":"xxxx-yyyy.trycloudflare.com"}
```

### 原生参数表

| 参数 | 作用 | 建议 |
|---|---|---|
| `--url` | 源站完整地址，可写 `http://localhost:P`、`https://localhost:P`、`http://192.168.x.x:P` | 必填 |
| `--no-autoupdate` | 关闭自动更新，避免后台升级打断隧道 | 建议常加 |
| `--metrics` | 本地指标端口，`/quicktunnel` 返回 hostname | 自动化必加 |
| `--protocol http2` | 强制 HTTP2 传输（QUIC 被网络阻断时有用） | 仅在连不上边缘时试 |
| `--allowed-mail you@example.com` | 访客需邮箱 PIN 验证，双方都不需要 CF 账号 | 需要访问控制时 |
| `--loglevel debug` | 详细日志 | 排障时 |

---

## 3. 可复用启动脚本（带 429 自动重试）

仓库里的 `scripts/tunnel.js` 是**通用脚本**：只依赖 Node 内置模块（≥18）+ cloudflared，不依赖任何 npm 包，也不引用项目内其他文件，可直接拷到别的项目。

**接入任意项目只需两步**：

1. 复制 `scripts/tunnel.js` 到目标项目的 `scripts/`（或任意目录）
2. 在目标项目 `package.json` 加：

```json
"scripts": {
  "tunnel": "node scripts/tunnel.js",
  "tunnel:check": "node scripts/tunnel.js --check",
  "tunnel:wait": "node scripts/tunnel.js --wait"
}
```

```bash
npm run tunnel:check     # 只检查 cloudflared 路径/版本/当前配置，不开隧道
npm run tunnel           # 开隧道（5 次退避重试），保持进程；Ctrl+C 结束
npm run tunnel:wait      # 持续限流时挂机等待，窗口恢复自动建隧道
```

### 环境变量全表

| 变量 | 默认值 | 说明 |
|---|---|---|
| `TUNNEL_URL` | `http://localhost:<TUNNEL_PORT>` | **完整源站地址**，配其他服务时最常用；支持 https 源站与局域网地址 |
| `TUNNEL_PORT` | `10000` | 源站端口（未设 `TUNNEL_URL` 时生效） |
| `TUNNEL_PROTOCOL` | 空 | 传给 `--protocol`，如 `http2` |
| `TUNNEL_MAX_RETRY` | `5`（`--wait` 时 `10000`） | 最大**尝试次数**（含首次），失败即按退避间隔重试 |
| `TUNNEL_WAIT_MINUTES` | `120` | 仅 `--wait` 模式：挂机等待总时长上限（分钟），到点仍未成功则退出 |
| `TUNNEL_METRICS_PORT` | `20242` | 本地 metrics 端口；同时跑多条隧道需各不相同 |
| `TUNNEL_ALLOWED_MAIL` | 空 | 设置后自动追加 `--allowed-mail` |
| `CLOUDFLARED` | 自动探测 | 显式指定可执行文件；自动探测顺序：Windows 两个 Program Files → `/usr/local/bin` → `/usr/bin` → PATH |

典型复用示例（另一个项目跑在 3000 端口）：

```bash
TUNNEL_PORT=3000 npm run tunnel
# 或源站不是本机 / 是 https：
TUNNEL_URL=https://localhost:8443 npm run tunnel
```

### 脚本行为

- 最多 `MAX_RETRY` 次尝试，退避 **15s / 25s / 45s / 85s / 120s**（默认 5 次尝试用前 4 个间隔，第 5 次失败即退出；`--wait` 模式次数用尽前按末项 120s 持续重试）
- `npm run tunnel:wait`（`--wait`）：**挂机等待模式**，用于持续限流窗口；默认最多 `10000` 次尝试且总时长上限 `TUNNEL_WAIT_MINUTES=120` 分钟，窗口一恢复立即拿到域名并保持隧道
- 通过 stdout/stderr 正则检测 `status 429` / `429 Too Many Requests`，以及 cloudflared 提前退出，均触发重试
- 每秒轮询 `--metrics` 的 `/quicktunnel` 取 hostname，成功后醒目打印公网地址并保持进程
- `SIGINT` 时清理子进程

> 设计依据：429 是**共享时间窗口型**限流，连续猛重试反而更容易撞限流，必须拉开间隔。

---

## 4. 应用侧必须做的适配（配其他服务最容易踩的坑）

隧道只做转发，域名每次都变、协议是 HTTPS。**应用代码必须满足**：

| 项 | 要求 | 做法 / 原因 |
|---|---|---|
| 资源路径 | 用**相对路径**，不要硬编码 `http://localhost:P` 或写死域名 | 页面里写 `/api/...`、`/style.css`；绝对地址会绕过隧道直连失败 |
| WebSocket | 前端按 `location.protocol` 自适应 `wss`/`ws`，同源连接 | 见下方代码片段 |
| API / 页面同源 | 页面、REST、WS 尽量**同一端口** | 避免跨域；URL 每次变化无法预先配白名单 |
| 监听地址 | 服务监听 `0.0.0.0` 或至少 `localhost`；端口用 `process.env.PORT` | 容器 / 局域网源站必须 0.0.0.0 |
| 代理头 | 服务端信任 `X-Forwarded-Proto` / `X-Forwarded-Host`（如 Express `app.set('trust proxy', 1)`） | 否则生成 `http://` 重定向、secure cookie 判定错误 |
| Cookie | HTTPS 下 `Secure`；跨域 `SameSite=None` | 或干脆无状态 / token 放 localStorage |
| 固定域名依赖 | OAuth `redirect_uri`、Webhook 回调登记、JWT issuer、CORS 白名单等**不要写死** | 隧道重启 URL 变化会全部失效 |
| SSE | 不要用 | Quick Tunnel 明确不支持，长轮询 / WebSocket 可用 |
| 健康检查 | 暴露一个轻量 `GET /healthz` | 便于验收与后续接云托管 |

WebSocket 自适应片段（ES2017，兼容 iOS Safari / 安卓浏览器）：

```js
var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
var ws = new WebSocket(proto + location.host + '/ws');
```

---

## 5. 429 限流：两类要分清

| 类型 | 发生时机 | 影响 |
|---|---|---|
| **provisioning 429**（`quick tunnel provisioning failed with status 429`） | **申请域名时，隧道尚未建立** | 只卡「开隧道」这一步；**已建立的隧道、已运行的业务、WebSocket 完全不受影响** |
| **运行中 429**（边缘侧） | 隧道在线，请求超过**每条隧道 200 个并发请求**的文档硬限制 | 超限由边缘直接返回 429 不转发源站，表现为个别资源加载失败；普通 5 人级应用远达不到 |

**频率 / 配额**：官方**未公布** provisioning 的精确速率，只说明「无 uptime 保证、可随时限流」。社区 2026 年 12 月经验数据：

- GitHub Actions 场景约 **15–25% 的运行**会撞 provisioning 429
- 有持续约 **2 小时**的限流窗口案例，间隔 54 分钟重试仍失败
- 本机样本：10 秒内连续 2 次失败，间隔约 1 分钟后第 3 次成功 → 共享时间窗口，不是账号封禁
- 与协议无关（QUIC 与 `--protocol http2` 同样 429），换端口 / 换浏览器无效

**处理**：用 `scripts/tunnel.js` 自动退避重试；手动重试也要拉开几十秒到几分钟，别一口气猛试。实测运行中隧道连续 40 次 + 20 并发请求全部 200、零 429。

### 5.1 持续 429 窗口的应对（实测 2026-12-27 19:57–20:05）

**现象与判定**：原生命令每次立刻 429；`npm run tunnel` 5 次退避（15/25/45/85s，约 3 分钟）**全部 429** → 判定为 Tunnelstore 侧**持续限流窗口**，不是本地配置/端口/协议问题（同时确认旧隧道已断：公网 `/healthz` 530、metrics 空、无 cloudflared 进程）。社区 2026-12-12 有 06:43–08:39 UTC 约 2 小时窗口、间隔 54 分钟仍失败的同类报告；官方/社区**没有给出绕过方法或 `Retry-After`**。

**处理顺序**（按优先级）：

1. **别反复手敲 `cloudflared tunnel --url ...`** —— 原生命令撞 429 直接退出，无重试，频繁申请只会延长窗口。
2. **`npm run tunnel:wait` 挂机等待**（首选）：默认 120 分钟上限、120s 间隔持续申请，窗口一恢复自动建隧道并打印链接。可用 `TUNNEL_WAIT_MINUTES` 调整。
3. 期间急需临时链接 → 备用隧道（下表），但都有额外代价，不建议当主力。
4. 需要长期稳定 → Named Tunnel（CF 账号 + 自有域名，仍免卡）或云托管（Koyeb）。

| 备用方案 | 命令 | 本次实测 |
|---|---|---|
| localhost.run | `ssh -R 80:localhost:P nokey@localhost.run` | 拿到 `https://*.app.lhr.life`，但国内 DNS 污染到 `183.192.65.101`、代理与直连均失败 → 国内不可用 |
| Pinggy | `ssh -p 443 -R0:localhost:P qr@free.pinggy.io` | 零账号零卡，给两个域名；`*.run.pinggy-free.link` 静态资源 200 且 `wss` 握手成功收到 `lobby`，但首字节 10–18s、零星超时，免费隧道 **60 分钟过期**，业务链路未跑通 → 仅应急 |
| localtunnel | `npx localtunnel --port P` | `loca.lt` 可达、`?new` 能分配域名，但本机环境客户端连 `localtunnel.me` 被网络策略拦截，未建立隧道 |

---

## 6. 验收清单

```bash
# 1) 页面 / 资源 / 健康检查
for p in / /healthz /app.js; do
  curl -s -o /dev/null -w "$p %{http_code} %{size_download}B %{time_total}s\n" \
    --max-time 20 "https://<你的隧道域名>$p"
done

# 2) 域名读取（脚本模式下）
curl -s http://127.0.0.1:20242/quicktunnel
```

WebSocket 握手（Node，需 `ws` 包；无依赖时可用浏览器控制台或 `wscat`）：

```js
const WebSocket = require('ws');
const ws = new WebSocket('wss://<你的隧道域名>/ws');
ws.on('open', () => { console.log('WS OPEN'); ws.send('ping'); });
ws.on('message', d => console.log('WS MSG', String(d).slice(0, 120)));
ws.on('error', e => console.error('WS ERROR', e.message));
```

3) 真机：iOS Safari + 安卓普通浏览器各打开一次，确认页面与长连接正常。
4) 业务链路：跑一遍核心流程再下结论（本项目示例：`SMOKE_URL=wss://<你的隧道域名>/ws npm run smoke bot`，实测经公网打完整局 20 墩 + 再来一局通过）。

---

## 7. 限制与替代

| 限制 | 说明 |
|---|---|
| 电脑要常开 | 服务和 cloudflared 进程都在本机 |
| URL 随机 | 每次重启隧道都变，无法绑定域名 / 固定回调地址 |
| 无 SLA | 官方定位调试 / 分享，可能随时断 |
| 200 并发 | 每条隧道硬限制 |
| 国内访问 | Cloudflare 边缘偶发不稳；可用 `TUNNEL_PROTOCOL=http2` 试 |
| 不支持 SSE | 换 WebSocket / 长轮询 |

需要长期稳定时按投入递增选择：

| 方案 | 账号 / 卡 | 特点 |
|---|---|---|
| **Cloudflare Named Tunnel** | 需 CF 账号 + 自有域名 | 固定域名、可配 ingress 规则、仍免卡 |
| **localhost.run** | 零账号零卡 | `ssh -R 80:localhost:P nokey@localhost.run`；本机实测国内 DNS 污染 / TLS 握手失败，不推荐国内 |
| **Koyeb / Render 免费层** | 免卡（Render 部分新账号会要求绑卡） | 云端托管、固定域名、闲置休眠、无需开电脑 |

---

## 8. 本项目（seek-friend）实际配置示例

| 项 | 值 |
|---|---|
| 源站 | `http://localhost:10000`（`npm start`） |
| 命令 | `npm run tunnel`（等价于 `node scripts/tunnel.js`） |
| 检查 | `npm run tunnel:check` |
| 前端适配 | `public/app.js` 按 `location.protocol` 自动切 `wss` 同源连 `/ws` |
| 实测 | `/`、`/healthz`、`/app.js`、`/style.css` 全 200；`wss` 握手成功；经公网打完完整一局（20 墩、`DEFENDER_WIN`、再来一局通过） |

---

## 附：故障速查

| 现象 | 原因 / 处理 |
|---|---|
| `quick tunnel provisioning failed with status 429` | provisioning 限流，脚本已自动重试；手动间隔 1 分钟以上再试，`--protocol http2` 无效 |
| `cloudflared: command not found` | Windows MSI 装到 `C:\Program Files (x86)\cloudflared\`，新开终端或设 `CLOUDFLARED` 绝对路径 |
| 公网 502 / 连接被拒 | 源站没启动、端口写错、监听地址不对；先 `curl http://localhost:P/healthz` |
| 页面能开但 WS 失败 | 前端硬编码了 `ws://` 或 `localhost`；改为 `wss` 同源相对地址 |
| 反复 301 / cookie 不生效 | 服务端未信任 `X-Forwarded-Proto`；Express 加 `app.set('trust proxy', 1)` |
| `address already in use: 20242` | 已有另一条隧道占用 metrics 端口；换 `TUNNEL_METRICS_PORT` |
