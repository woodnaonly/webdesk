<div align="center">

# WebDesk 云桌面

**类 macOS / iPadOS 毛玻璃风格个人云桌面、浏览器新标签页与高性能 Rust 自托管全栈套件**

简体中文 | [English](README_EN.md)

[![CI](https://github.com/woodnaonly/webdesk/actions/workflows/ci.yml/badge.svg)](https://github.com/woodnaonly/webdesk/actions/workflows/ci.yml)
[![GHCR](https://img.shields.io/badge/GHCR-ghcr.io%2Fwoodnaonly%2Fwebdesk-2496ED?logo=docker&logoColor=white)](https://github.com/woodnaonly/webdesk/pkgs/container/webdesk)
[![License: MIT](https://img.shields.io/badge/License-MIT-22C55E.svg)](LICENSE)
[![Node >= 22.16.0](https://img.shields.io/badge/Node-%3E%3D22.16.0-339933?logo=node.js&logoColor=white)](.node-version)
[![Rust 1.99.0](https://img.shields.io/badge/Rust-1.99.0-CE422B?logo=rust&logoColor=white)](rust-toolchain.toml)

</div>

---

WebDesk 是一套开箱即用的个人云桌面与浏览器新标签页全栈套件，包含 **Web 主站（React SPA）**、**Chrome / Edge / Firefox Manifest V3 配套扩展**与 **Rust 单二进制云同步后端**。内置简体中文 / English 双语切换，支持本地优先（免登录即用）与可选自托管账号云同步，单容器即可同时托管后端 API、SQLite WAL 数据库、受 CSP 沙箱隔离的 `/uploads` 与前端静态资源。

## 核心特性

- **毛玻璃桌面与多尺寸磁贴**：支持 `1x1` / `2x1` / `1x2` / `2x2` / `4x2` 多尺寸磁贴、多分页管理、拖拽排序与合并文件夹、自定义灵动 Dock、浅色 / 深色 / 跟随系统 / 日落四档主题、**中英双语 i18n（简体中文 / English）**，以及双击时钟一键切换极简模式。
- **页内小窗速览**：内置 `/api/v1/directory/check-embed` 响应头安全预检，支持页内悬浮小窗浏览网页，不可嵌入站点自动提示一键新标签页打开。
- **9 款实用小组件与内置工具**：天气、待办、便签、番茄钟、快捷翻译、世界时钟、倒数纪念日、全网热榜、每日一言，外加 JSON 格式化、二维码生成、书签导入导出、浏览器扩展管理与 17 分类 161 站点导航库。
- **免登录 6 位短码快传**：无需账号即可通过 6 位无歧义短码（15 分钟 / 24 小时 / 7 天）在不同设备间安全迁移脱敏后的桌面布局（亦可通过 `SHARE_REQUIRE_AUTH=true` 收紧为登录后创建）。
- **生产级安全、多端会话与数据可靠性**：Argon2id 密码哈希、**多端活跃会话管理**（`GET /api/v1/auth/sessions`、单端吊销与一键踢出其他设备）、`token_version` 全端即时吊销、自助注销账号（`DELETE /api/v1/user/me`）、DNS 解析级 SSRF 防护、上传魔数校验与 SVG 深度净化、乐观锁云同步与分组历史快照（手动 / 自动 / 恢复前 / 重置前）。

## 技术架构

```text
┌───────────────────────────┐      ┌─────────────────────────────────────┐
│   Web SPA (React 19)      │      │   Chrome / Edge Extension (MV3)     │
│   Vite 6 + Tailwind v4    │      │   New Tab + Popup + Context Menu    │
└─────────────┬─────────────┘      └──────────────────┬──────────────────┘
              │          @webdesk/shared              │
              └───────────────────┬───────────────────┘
                                  ▼ HTTPS / REST
┌────────────────────────────────────────────────────────────────────────┐
│            WebDesk Rust Backend (Axum 0.8 + Tokio + SQLx 0.8)          │
│  • 统一静态托管 SPA + CSP 沙箱 /uploads + 编译期内置 docs/presets.json    │
│  • Auth (Argon2id + HS256 JWT + token_version)                         │
│  • SafeDnsResolver SSRF Guard + 分片滑动窗口限流 + 双层内存/SQLite 缓存   │
└─────────────────────────────────┬──────────────────────────────────────┘
                                  ▼ Local Disk (WAL Dual-Pool)
                   ┌──────────────────────────────┐
                   │   SQLite WAL (11 Core Tables) │
                   │   + ./data/uploads            │
                   └──────────────────────────────┘
```

---

## 30 秒极速部署（GHCR 免编译启动）

默认 `docker-compose.yml` 直接拉取 GitHub Container Registry 官方多架构镜像（`linux/amd64` + `linux/arm64`），无需在服务器安装 Rust 或 Node 编译环境即可启动，内置 `read_only`、`no-new-privileges`、`cap_drop: ALL` 与非特权 `webdesk (1000:1000)` 运行加固。

> **重要部署与调试提示**：
> 1. **同机反代防直连绕过**：使用 Nginx / Caddy / Traefik 同机反向代理时，建议设置 `BIND_HOST=127.0.0.1`（`init-env.mjs --bind-loopback`），防止外部流量绕过反代直连容器 `3000` 端口。
> 2. **本机/局域网纯 HTTP 首次测试**：Compose 默认面向公网 HTTPS 开启 `COOKIE_SECURE=true`。若通过 `http://localhost:3000` 或内网 HTTP 访问，**必须在 `.env` 中设置 `COOKIE_SECURE=false`**（`init-env.mjs --http-local`），否则浏览器不会携带登录 Cookie。
> 3. **SQLite WAL 必须挂载本地磁盘**：`./data` 目录必须位于宿主机本地文件系统（ext4 / xfs / APFS / NTFS），**严禁挂载在 NFS / SMB / CIFS 网络文件系统**。

### 第 1 步：生成 `.env` 与高强度随机密钥（跨平台零依赖）

```bash
# 推荐：使用 Node.js >= 22.16.0 零依赖脚本一键生成 .env 与 32 字节高熵随机 JWT_SECRET
node scripts/init-env.mjs

# 常见快捷场景：
# - 同机反代部署（自动设置 BIND_HOST=127.0.0.1 并同步生产域名 CORS_ORIGINS）：
node scripts/init-env.mjs --bind-loopback --origin=https://desk.example.com
# - 本机或内网纯 HTTP 自定义端口快速体验（自动设置 COOKIE_SECURE=false 并同步 PORT / CORS_ORIGINS）：
node scripts/init-env.mjs --http-local --port=8080
# - 仅补全已有 .env 中空缺的 JWT_SECRET（保留其他自定义项）：
node scripts/init-env.mjs --fill-missing
```

`scripts/init-env.mjs` 完整参数说明：
- `--template=<path>`：指定源模板文件（默认 `./.env.example`）
- `--out=<path>`：指定输出路径（默认 `./.env`，POSIX 下自动设为 `0600`）
- `--port=<port>`：设置宿主机 `PORT`（`1-65535`），未传 `--origin` 时同步更新 `CORS_ORIGINS`
- `--origin=<url>`：设置生产 `CORS_ORIGINS`（支持逗号分隔多源，拒绝通配符 `*`）
- `--http-local`：设置 `COOKIE_SECURE=false`（本机/内网纯 HTTP 调试）
- `--bind-loopback`：设置 `BIND_HOST=127.0.0.1`（同机反代防直连绕过）
- `--fill-missing`：目标 `.env` 已存在时仅补全空缺密钥
- `--force`：强制覆盖已存在的目标 `.env`
- `--dry-run`：仅预览将更新的键与配置告警，不写盘

若宿主机未安装 Node.js，也可手动复制模板并填入随机密钥：

```bash
cp .env.example .env
# 用 openssl rand -hex 32 生成高熵随机密钥填入 JWT_SECRET
```

### 第 2 步：拉取预构建镜像并启动

```bash
docker compose up -d
```

验证服务状态：

```bash
docker compose ps
curl -fsS http://127.0.0.1:3000/api/v1/health
```

### 可选：从本地源码编译构建启动

若需要修改源码后本地构建镜像，使用配套 override 文件即可（保持平滑兼容）：

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### 可选：极致无特权 Distroless Rootless 与 Kubernetes / Prometheus 部署

`Dockerfile` 将默认的 `runtime`（`debian:bookworm-slim` + `setpriv` 降权）作为末尾默认构建目标以确保普通 `docker build .` 兼容宿主机默认卷，同时提供基于 **`gcr.io/distroless/cc-debian12:nonroot`**（无 Shell、无包管理器、内置最小 `/etc/passwd` 与 `HOME=/app`、零 Linux Capabilities、显式 `USER 1000:1000`、原生 exec 形式 `HEALTHCHECK`）的 `runtime-rootless` 构建目标，并在 GHCR 同步发布 `-rootless` 多架构镜像标签（如 `ghcr.io/woodnaonly/webdesk:2.0.0-rootless`）：

```bash
mkdir -p ./data
chown -R 1000:1000 ./data
# 推荐：使用配套 override 文件一键切换 Distroless 镜像并清空全部 cap_add（Rust 启动会自动建 uploads/.uploads_tmp）
docker compose -f docker-compose.yml -f docker-compose.rootless.yml up -d
# 或本地从源码构建 Distroless rootless 镜像：
DOCKER_TARGET=runtime-rootless docker compose -f docker-compose.yml -f docker-compose.build.yml -f docker-compose.rootless.yml up -d --build
```

开箱即用的生产运维生态模板：
- **Kubernetes Rootless 清单**（Deployment + RWO PVC + Service + Secret 挂载 + 最小化 `NetworkPolicy`，全套 `readOnlyRootFilesystem` / `capabilities.drop: [ALL]` / `runAsUser: 1000` / `fsGroup: 1000`，零 I/O `/api/v1/livez` 存活探针与 `/api/v1/health` 就绪/启动探针）：[docs/deploy/kubernetes-rootless.yaml](docs/deploy/kubernetes-rootless.yaml)
- **Prometheus 抓取配置与核心告警模板**（可直接通过 `promtool check config` / `promtool check rules` 校验，Bearer Token 鉴权抓取 `/metrics`，内置宕机、5xx 飙升、异步日志丢弃 `webdesk_logs_dropped_total` 与限流告警）：[docs/deploy/prometheus/prometheus.yml](docs/deploy/prometheus/prometheus.yml) · [docs/deploy/prometheus/alerts.yml](docs/deploy/prometheus/alerts.yml)

---

## 生产环境变量说明

| 变量名 | 默认值（容器/生产） | 必填 | 说明 |
| --- | --- | --- | --- |
| `WEBDESK_IMAGE` | `ghcr.io/woodnaonly/webdesk:latest` | 否 | Compose 拉取的容器镜像地址与版本号（生产建议锁定如 `:2.0.0` 或 `:2.0.0-rootless`） |
| `BIND_HOST` | `0.0.0.0` | 否 | 宿主机端口绑定网卡；同机反向代理强烈建议设为 `127.0.0.1` |
| `HOST` | 容器固定 `0.0.0.0`（本地默认 `127.0.0.1`） | 否 | 容器内由 `docker-compose.yml` 固定为 `0.0.0.0`；宿主机暴露网卡请配置 `BIND_HOST` |
| `PORT` | `3000` | 否 | 宿主机对外映射端口（容器内部固定监听 `3000`） |
| `MEM_LIMIT` | `512m` | 否 | Docker Compose 容器内存硬上限 |
| `WEBDESK_ENV` | `production` | 推荐 | 设为 `production` 时强制启用高强度密钥门禁，且禁止同时开启 `DEV_MODE=true` |
| `DEV_MODE` | `false` | 否 | 本地开发模式开关（生产必须为 `false`，且与 `WEBDESK_ENV=production` 互斥） |
| `FRONTEND_DIST_DIR` | `/app/frontend-dist`（本地 `../frontend/dist`） | 否 | 前端 SPA 构建产物目录，存在 `index.html` 时自动托管静态页面与 History 回退 |
| `PRESETS_PATH` | `../docs/presets.json`（可选覆盖） | 否 | 可选预置数据 JSON 覆盖路径；未设置或文件不存在时使用编译期内嵌的 `docs/presets.json` |
| `JWT_SECRET` | 无 | **是** | HS256 JWT 签名密钥（>= 32 字节；也支持 `JWT_SECRET_FILE`） |
| `JWT_SECRET_FILE` / `JWT_SECRET_PREVIOUS` | 空 | 否 | Docker Secrets 密钥文件路径（`*_FILE`）与上一代轮换密钥（`*_PREVIOUS` / `*_PREVIOUS_FILE`） |
| `JWT_EXPIRES_DAYS` | `30` | 否 | JWT 会话有效天数（`1..=365`） |
| `COOKIE_SECURE` | `true`（Compose） | 推荐 | HTTPS 公网部署保持 `true`；纯 HTTP 调试需设为 `false` |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | 推荐 | 允许跨域与 Cookie CSRF 校验的 Web 来源白名单（逗号分隔，禁止 `*`；严格同源自动放行） |
| `ALLOWED_EXTENSION_IDS` | `gcjapfhfjkajhphodmbapdfgafoodajg` | 否 | 允许跨域访问的浏览器扩展 ID 白名单（英文逗号分隔） |
| `ALLOW_REGISTRATION` | `true` | 否 | 是否允许新用户注册；个人私有实例在首号注册完成后可设为 `false` |
| `MAX_USERS` | 空（不限制） | 否 | 可选最大注册用户数硬上限（非负整数，`0` 等效关闭注册，个人单用户可设为 `1`） |
| `TRUST_PROXY_HEADERS` | `false` | 否 | 需与 `TRUSTED_PROXIES` 同时满足才会解析 `X-Forwarded-For` / `X-Real-IP`（开启时同步进入严格密钥模式） |
| `TRUSTED_PROXIES` | `127.0.0.1/32,::1/128` | 否 | 受信任反代 IP/CIDR 白名单（Docker Bridge 同机反代需追加 `172.16.0.0/12`） |
| `MAX_UPLOAD_QUOTA_MB` | `100` | 否 | 单用户累计上传文件存储总配额（MB，单文件硬限 10MB，SVG 硬限 256KB） |
| `UPLOAD_RATE_LIMIT_PER_MIN` | `20` | 否 | 文件上传接口每分钟滑动窗口请求上限 |
| `ARGON2_MAX_CONCURRENCY` | `6` | 否 | Argon2id 密码哈希/校验并发信号量上限（`1..=64`） |
| `SHARE_REQUIRE_AUTH` | `false` | 否 | 是否要求登录后才可调用 `POST /api/v1/share` 创建 6 位桌面分享短码 |
| `DIRECTORY_PROXY_RATE_LIMIT_PER_MIN` | `60` | 否 | 站点图标抓取与小窗嵌入预检接口每分钟限流上限 |
| `DIRECTORY_PROXY_REQUIRE_AUTH` | `false` | 否 | 是否要求登录才可调用站点图标抓取与小窗嵌入预检接口（公网私有实例可设为 `true`） |
| `DAILY_HOT_API_URL` | 空 | 否 | 可选外置 `DailyHotApi` 地址（允许 Docker 私网容器如 `http://dailyhot:6688`，仍阻断云元数据 IP；失败自动回退原生抓取） |
| `DATABASE_URL` | `sqlite:/app/data/webdesk.db?mode=rwc` | 否 | SQLite 连接串（入口脚本自动推导数据目录与 DB 前缀权限） |
| `UPLOAD_DIR` | `/app/data/uploads` | 否 | 上传目录（入口脚本自动同步维护同级 `.<basename>_tmp` 暂存目录权限） |
| `RUST_LOG` | `info` | 否 | 服务端日志级别（`trace \| debug \| info \| warn \| error`） |
| `LOG_FORMAT` | `text` | 否 | 服务端日志格式（`text` 文本 \| `json` 单行结构化 JSON） |
| `METRICS_TOKEN` / `METRICS_TOKEN_FILE` | 空（关闭） | 否 | 可选 Prometheus `/metrics` 与 `/api/v1/metrics` 鉴权令牌（支持 Docker/K8s Secret 文件 `*_FILE`；未设置时返回 `404`；生产/严格模式要求长度 >= 32 字节） |

### 内置 Rust 运维 CLI 与 Docker Secrets

无需在宿主机安装 Node.js 或 `sqlite3`，可直接通过容器内的 `/app/webdesk-backend`（或本地构建二进制）执行零依赖运维命令：

```bash
# 1. 在线热备份 SQLite 单文件快照（VACUUM INTO，拒绝覆盖已存在文件）
docker compose exec -u 1000:1000 webdesk /app/webdesk-backend --backup /app/data/webdesk-backup.db

# 2. 忘记密码时重置账号密码（Argon2id 哈希并自增 token_version 立即吊销全部旧会话）
docker compose exec -u 1000:1000 -e WEBDESK_NEW_PASSWORD='NewStrongPassword!' webdesk \
  /app/webdesk-backend --reset-password alice

# 3. 零依赖生成高熵 .env 文件（与 scripts/init-env.mjs 参数完整对齐：
#    支持 [<output_path>] / --out <path> / --http-local / --bind-loopback / --port <port> / --origin <url> / --fill-missing / --force）
#    提示：推荐使用标准 `:2.0.0` 镜像（入口脚本自动对齐宿主机目录/文件属主 UID:GID）；若使用 `:2.0.0-rootless` 镜像，需确保挂载目录对 UID 1000 可写。
docker run --rm -v "$PWD:/out" ghcr.io/woodnaonly/webdesk:2.0.0 --init-env /out/.env
# 同机反代生产初始化示例：
docker run --rm -v "$PWD:/out" ghcr.io/woodnaonly/webdesk:2.0.0 \
  --init-env /out/.env --bind-loopback --origin=https://desk.example.com --force
# 本地纯 HTTP 自定义端口初始化示例：
docker run --rm -v "$PWD:/out" ghcr.io/woodnaonly/webdesk:2.0.0 \
  --init-env /out/.env --http-local --port=8080 --fill-missing

# 4. 内置健康检查探针（仅在 /api/v1/health 返回 HTTP 200 时退出 0）
docker compose exec -u 1000:1000 webdesk /app/webdesk-backend --healthcheck
```

> **Docker Secrets 与无停机密钥轮换**：支持通过 `JWT_SECRET_FILE` 从只读文件（如 `/run/secrets/jwt_secret`）加载密钥；轮换密钥时，将旧密钥移入 `JWT_SECRET_PREVIOUS`（或 `JWT_SECRET_PREVIOUS_FILE`）并填入新密钥重启即可平滑过渡。

---

## 反向代理配置示例

所有反向代理配置需共同确保：**放行 12MB 上传请求体**、**正确传递真实客户端 IP**（同时在 `.env` 中设置 `BIND_HOST=127.0.0.1`、`TRUST_PROXY_HEADERS=true`、`TRUSTED_PROXIES=127.0.0.1/32,::1/128,172.16.0.0/12` 与 `CORS_ORIGINS=https://desk.example.com`）。

### 1. Nginx

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name desk.example.com;

    # ssl_certificate / ssl_certificate_key ...
    client_max_body_size 2m;

    # 1. 图片上传接口：对齐后端 12MB 路由限额
    location = /api/v1/upload {
        client_max_body_size 12m;
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # 2. 其余 API、/uploads 静态沙箱与前端 SPA
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 2. Caddy（自动 HTTPS）

```caddyfile
desk.example.com {
    encode zstd gzip

    # 1. 上传接口放行 12MB
    handle /api/v1/upload {
        request_body {
            max_size 12MB
        }
        reverse_proxy 127.0.0.1:3000 {
            header_up X-Real-IP {remote_host}
        }
    }

    # 2. 其余路由保持 2MB 精简请求体上限
    handle {
        request_body {
            max_size 2MB
        }
        reverse_proxy 127.0.0.1:3000 {
            header_up X-Real-IP {remote_host}
        }
    }
}
```

### 3. Traefik v3（Docker Labels 动态配置示例）

将以下 `labels` 与反代网络追加至 `docker-compose.override.yml`（**务必在 `.env` 中设置 `TRUST_PROXY_HEADERS=true` 并将 `traefik-public` 所在 Docker 网段加入 `TRUSTED_PROXIES`**，例如 `TRUSTED_PROXIES=127.0.0.1/32,::1/128,172.16.0.0/12`，以便后端准确解析真实客户端 IP）：

```yaml
services:
  webdesk:
    networks:
      - traefik-public
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.webdesk.rule=Host(`desk.example.com`)"
      - "traefik.http.routers.webdesk.entrypoints=websecure"
      - "traefik.http.routers.webdesk.tls.certresolver=letsencrypt"
      - "traefik.http.services.webdesk.loadbalancer.server.port=3000"
      - "traefik.http.middlewares.webdesk-buffering.buffering.maxRequestBodyBytes=12582912"
      - "traefik.http.routers.webdesk.middlewares=webdesk-buffering"

networks:
  traefik-public:
    external: true
```

---

## 版本升级与回滚指南

### 平滑升级

```bash
# 1. 升级前先做一次在线一致性热备份（含数据库 + uploads）
node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups

# 2. 更新 .env 中的 WEBDESK_IMAGE 标签（或直接拉取最新 stable）并重启
docker compose pull
docker compose up -d

# 3. 检查容器健康状态与版本
docker compose ps
curl -fsS http://127.0.0.1:3000/api/v1/health
```

### 安全回滚

若新版本出现异常或需回退到升级前快照：

```bash
# 1. 停止运行中的容器（避免 SQLite WAL 并发写入冲突）
docker compose stop webdesk

# 2. 校验并应用升级前备份包（自动检测活跃 WAL、原子替换 uploads/ 并清理脏文件）
node scripts/restore-sqlite.mjs \
  --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz \
  --target-dir=./data \
  --apply --force

# 3. 将 .env 中 WEBDESK_IMAGE 改回旧版本号（如 ghcr.io/woodnaonly/webdesk:2.0.0）并拉起
#    提示：若使用 Distroless `runtime-rootless` 镜像，恢复后需先执行 `chown -R 1000:1000 ./data` 再启动；
#    大体积备份恢复时可通过 `--staging-dir=./data/.restore-stage` 指定与目标同盘的暂存目录避免撑爆 `/tmp`。
docker compose up -d
```

---

## SQLite WAL 在线热备份与定时任务模板

后端启用 SQLite **WAL** 模式，**严禁在容器运行期间直接 `cp ./data/webdesk.db`**。请使用内置零依赖热备脚本（需宿主机 Node.js >= 22，文件名统一采用 UTC 时间戳，TAR 权限统一 `0644`，并基于 `stream/promises` `pipeline` 防止磁盘满崩溃）：

```bash
# 手动执行一次热备（默认输出至 ./backups，保留 14 天）
node scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14

# 只读校验备份包（校验 backup-meta.json 与 PRAGMA integrity_check）
node scripts/restore-sqlite.mjs --archive=./backups/webdesk-full-YYYYMMDD-HHMMSS.tar.gz
```

### Linux / macOS 定时热备（`crontab -e`）

> **权限与日志提示**：容器内进程以 UID `1000`（`webdesk`）运行并持有 `./data/webdesk.db` 及 `-wal`/`-shm` 属主。`scripts/backup-sqlite.mjs` 在 POSIX 下会自动拦截以 `root (UID 0)` 直接打开非 root 属主 SQLite 数据库（避免产生 root 属主的 `-wal`/`-shm` 破坏容器写入）；请使用 **UID `1000` 用户**运行下方定时任务或改用容器内置 `docker compose exec -u 1000:1000 webdesk /app/webdesk-backend --backup ...`（仅在确认自行修正权限时传 `--allow-uid-mismatch`）。在 Node.js 22 上调用内置 `node:sqlite` 时建议附加 `--no-warnings=ExperimentalWarning`。

```cron
# 每天凌晨 03:15 执行 WebDesk 在线热备并保留最近 14 天归档
15 3 * * * cd /opt/webdesk && /usr/bin/node --no-warnings=ExperimentalWarning scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14 >> /var/log/webdesk-backup.log 2>&1
```

### Windows 定时热备（PowerShell 计划任务）

```powershell
$action = New-ScheduledTaskAction -Execute "node.exe" `
  -Argument "--no-warnings=ExperimentalWarning scripts/backup-sqlite.mjs --db=./data/webdesk.db --out-dir=./backups --keep-days=14" `
  -WorkingDirectory "C:\srv\webdesk"
$trigger = New-ScheduledTaskTrigger -Daily -At 3:15AM
Register-ScheduledTask -TaskName "WebDesk-SQLite-Backup" -Action $action -Trigger $trigger -Description "Daily WebDesk SQLite WAL online backup"
```

---

## 跨平台本地开发（Windows / macOS / Linux）

### 环境要求

- **Node.js** `>= 22.16.0`（根目录 [.node-version](.node-version) 已锁定 `22.16.0`）
- **pnpm** `>= 10.0.0`（仓库通过 `packageManager` 锁定 `pnpm@10.32.1`，推荐 `corepack enable`）
- **Rust** 与 [rust-toolchain.toml](rust-toolchain.toml) 一致（含 `rustfmt`、`clippy`）

### 快速启动

```bash
# 1. 安装工作区依赖
pnpm install --frozen-lockfile

# 2. 初始化后端本地开发配置（默认 DEV_MODE=true，独立使用 backend/data/webdesk.db）
# macOS / Linux:
cp backend/.env.example backend/.env
# Windows PowerShell:
# Copy-Item backend\.env.example backend\.env -ErrorAction SilentlyContinue

# 3. 一键并行启动 Rust 后端（固定 cwd=backend/）与前端 Vite 开发服务器
pnpm dev

# 如需同时监听编译 Chrome MV3 扩展：
pnpm dev -- --with-extension
```

> **Windows 提示**：`scripts/dev-all.mjs` 与 `scripts/run-cargo.mjs` 会自动探测 `%USERPROFILE%\.cargo\bin` 并注入子进程 `PATH`，无需每次手工修改终端环境变量；Windows 主动 `Ctrl+C` 时会先保留 2 秒优雅退出窗口让后端完成 SQLite `wal_checkpoint` 与日志刷盘后再强杀兜底，POSIX 平台则通过独立进程组与 5 秒强杀兜底确保不遗留孤儿 `webdesk-backend` 进程。

### 常用工程命令

| 命令 | 说明 |
| --- | --- |
| `pnpm init:env` | 基于 `.env.example` 跨平台生成 `.env` 与高熵随机生产密钥 |
| `pnpm bump:version <ver>` | 统一升级工作区全部 6 处版本号并离线刷新 `backend/Cargo.lock` |
| `pnpm backup:db` / `pnpm restore:db` | 执行 SQLite WAL 在线热备与备份校验/引导恢复 |
| `pnpm dev` / `pnpm dev:backend` / `pnpm dev:frontend` / `pnpm dev:extension` | 全栈或单模块本地开发服务 |
| `pnpm check:presets` / `pnpm sync:presets` | 校验或从 `docs/presets.json` 同步前端首屏冷启动预设 |
| `pnpm check:constants` | 以 `packages/shared/constants.json` 为基准源，校验 `constants.ts` 与 `backend/src/` 全量跨语言共享常量一致性 |
| `pnpm lint:web` | 校验 UTF-8 无 BOM、`.sh` LF 行尾、动态解析 pnpm `catalog:`、Rust 工具链一致性、`.env.example` 双端键集同步、扩展模块边界隔离及静态安全审计 |
| `pnpm lint:biome` / `pnpm format:check` | 运行 Biome 静态 lint 门禁（含 `frontend/public/sw.js`）与代码格式检查 |
| `pnpm lint:backend` / `pnpm fmt:backend` | 运行 `cargo clippy --locked --all-targets -- -D warnings` 与 `cargo fmt --check` |
| `pnpm typecheck` / `pnpm test` / `pnpm build` | 全工作区类型检查、单元测试与前端/扩展 DOM 测试（含 `--locked` 后端测试）与生产构建 |
| `pnpm pack:extension` | 构建 Chrome MV3 扩展、执行清单/CSP/产物审计并打包确定性提审 ZIP |
| `pnpm pack:firefox` / `pnpm build:firefox` / `pnpm audit:firefox` / `pnpm zip:firefox` | 构建（含前置扩展编译）、审计并打包 Firefox MV3 扩展发布 ZIP（要求 Firefox `>= 128.0`） |
| `pnpm check` | **全栈一键总门禁**：顺序执行所有校验、lint、类型检查、测试、构建与 Chrome/Firefox 扩展审计 |

---

## Chrome / Edge 与 Firefox（实验性）浏览器扩展加载

### Chrome / Edge（MV3）

```bash
pnpm pack:extension
```

构建产物位于 `extension/dist/`，提审压缩包位于 `extension/release/webdesk-extension-v<version>.zip`。在 `chrome://extensions/` 或 `edge://extensions/` 开启 **开发者模式** → **加载已解压的扩展程序** 选择 `extension/dist` 即可使用。

### Firefox（MV3 支持，要求 Firefox >= 128.0）

```bash
pnpm pack:firefox
```

构建产物位于 `extension/dist-firefox/`（自动转换 `browser_specific_settings.gecko` 与 `background.scripts`），发布压缩包位于 `extension/release/webdesk-extension-firefox-v<version>.zip`（GitHub Release 自动同步附带 Chrome 与 Firefox 双端 ZIP 及 `SHA256SUMS.txt`）。本地测试可在 `about:debugging#/runtime/this-firefox` 点击 **临时载入附加组件** 并选择 `extension/dist-firefox/manifest.json`。

---

## 相关文档与开源治理

- 接口契约、安全机制与数据库 DDL：[docs/api-contract.md](docs/api-contract.md)
- Kubernetes Distroless Rootless 部署清单：[docs/deploy/kubernetes-rootless.yaml](docs/deploy/kubernetes-rootless.yaml)
- Prometheus 抓取配置与告警规则模板：[docs/deploy/prometheus/prometheus.yml](docs/deploy/prometheus/prometheus.yml) · [docs/deploy/prometheus/alerts.yml](docs/deploy/prometheus/alerts.yml)
- 视觉设计系统、右键菜单规范与预置数据：[docs/design-and-presets.md](docs/design-and-presets.md)
- Chrome 扩展双语隐私权政策：[docs/privacy-policy.html](docs/privacy-policy.html)
- 浏览器扩展构建与使用说明：[extension/README.md](extension/README.md)
- 安全政策与自托管安全清单：[SECURITY.md](SECURITY.md)
- 参与贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 开源协议：[MIT License](LICENSE)
