# 安全政策（Security Policy）

## 1. 支持版本

WebDesk 仅对当前最新的主线发布版本提供安全修复支持：

| 版本 | 安全支持状态 |
| --- | --- |
| `1.x`（最新 Release） | ✅ 支持 |
| `< 1.0` / 未维护分支 | ❌ 不再支持 |

---

## 2. 漏洞披露流程

如果您在 WebDesk（Rust 后端、React 前端、Chrome MV3 扩展、容器镜像或运维脚本）中发现安全漏洞，**请勿通过公开 GitHub Issue 披露**，以免在补丁发布前造成自托管实例暴露风险。

请通过以下私密渠道之一报告：

1. **GitHub Security Advisories（推荐）**：在仓库页面的 **Security → Advisories → Report a vulnerability** 提交私密漏洞报告。
2. **安全联系邮箱**：发送加密或纯文本说明至 `woodnaonly@gmail.com`，邮件标题请包含 `[WebDesk Security]`。

请在报告中尽量提供：
- 受影响组件与版本号（或 Git commit hash）；
- 复现步骤、最小化 PoC 或受影响接口路径；
- 潜在安全影响评估及建议的缓解措施（如有）。

### 响应时间承诺
- **48 小时内**：确认收到报告并开始初步评估；
- **7 个工作日内**：反馈漏洞定级、修复计划或已确认的缓解方案；
- **补丁发布后**：经报告者同意，我们将在 Release Notes / Security Advisory 中致谢。

---

## 3. 自托管生产安全基线清单

在公网或多人环境中自托管 WebDesk 时，请务必逐项核对以下安全配置：

- [ ] **高熵独立密钥与 Docker Secrets / 平滑轮换**：使用 `node scripts/init-env.mjs`（或 `webdesk-backend --init-env` / `openssl rand -hex 32`）生成独立的 `JWT_SECRET` 与 `AI_ENCRYPTION_KEY`（均不少于 32 字节且互不相同）；支持通过 `JWT_SECRET_FILE` / `AI_ENCRYPTION_KEY_FILE` 从 Docker Secrets 文件挂载加载，轮换时通过 `JWT_SECRET_PREVIOUS` / `AI_ENCRYPTION_KEY_PREVIOUS` 实现无停机过渡。
- [ ] **生产模式与禁用开发模式**：确保 `WEBDESK_ENV=production` 且 `DEV_MODE=false`（后端启动时会拒绝在生产环境启用 `DEV_MODE=true`）。
- [ ] **强制 HTTPS 与 Cookie 安全**：公网 HTTPS 反向代理后保持 `COOKIE_SECURE=true`；仅在本机或内网纯 HTTP 调试时设为 `false`。
- [ ] **反代回环隔离与可信边界**：
  - 同机使用 Nginx / Caddy / Traefik 反代时，在 `.env` 中设置 `BIND_HOST=127.0.0.1`，防止外部流量绕过反代直连容器 3000 端口；
  - 仅在受控反代后开启 `TRUST_PROXY_HEADERS=true`，并将反代来源 IP/网段（Docker Bridge 场景含 `172.16.0.0/12`）精确配置到 `TRUSTED_PROXIES`。
- [ ] **严格 CORS 与扩展白名单**：将 `CORS_ORIGINS` 收紧为实际部署域名（禁止 `*`），按需配置 `ALLOWED_EXTENSION_IDS`。
- [ ] **注册与用户规模控制**：个人私有自托管在完成首个账号注册后，建议设置 `ALLOW_REGISTRATION=false`（或通过 `MAX_USERS=1` 限制最大注册人数）。
- [ ] **AI 代理与 SSRF 防护**：
  - 非本地公网自定义 `baseUrl` 强制要求 `https://`；公网部署保持 `AI_REQUIRE_AUTH_FOR_PROXY=true` 与 `AI_ALLOW_LOCAL_BASE_URL=false`；
  - 仅在自托管需访问本机或局域网 Ollama / LM Studio 时开启 `AI_ALLOW_LOCAL_BASE_URL=true`，并通过 `AI_ALLOWED_LOCAL_PORTS`（默认 `11434,1234`）与 `AI_ALLOWED_LOCAL_HOSTS` 严格限定允许访问的主机与端口。
- [ ] **可选指标端点鉴权**：若启用 Prometheus `/metrics` / `/api/v1/metrics` 采集，请配置高熵 `METRICS_TOKEN` 并避免将指标端点暴露至公网（未配置时默认返回 `404` 关闭）。
- [ ] **最小权限容器运行**：
  - 默认 `docker-compose.yml` 已启用 `read_only: true`、`no-new-privileges:true`、`cap_drop: [ALL]`；
  - 在 Kubernetes 或极致无特权场景中，优先使用 `runtime-rootless` 构建目标或预先 `chown -R 1000:1000 ./data` 并启用 `user: "1000:1000"` + 移除 `cap_add`。
- [ ] **上传限流与配额控制**：合理配置 `MAX_UPLOAD_QUOTA_MB`（默认 `100`）与 `UPLOAD_RATE_LIMIT_PER_MIN`（默认 `20`），避免磁盘被异常上传耗尽。
- [ ] **本地磁盘存储与定期热备**：确保 `./data` 挂载在宿主机本地文件系统（严禁 NFS/SMB），并配置定时 `node scripts/backup-sqlite.mjs` 在线热备与定期 `restore-sqlite.mjs` 完整性演练。
