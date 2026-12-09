# 贡献指南（Contributing to WebDesk）

感谢关注并参与 WebDesk 云桌面开源项目！在提交 Issue 或 Pull Request 之前，请先阅读本指南以确保开发环境、代码风格与验收门禁保持一致。

---

## 1. 开发环境准备

| 工具 | 要求版本 | 说明 |
| --- | --- | --- |
| **Node.js** | `>= 22.16.0` | 运行原生 `node:test`、`node:sqlite` 与 `--experimental-strip-types`（见 [.node-version](.node-version)） |
| **pnpm** | `>= 10.0.0`（仓库锁定 `pnpm@10.32.1`） | 推荐通过 `corepack enable` 自动激活与 `package.json` 一致的版本 |
| **Rust** | 与 [rust-toolchain.toml](rust-toolchain.toml) 一致 | 包含 `rustfmt` 与 `clippy` 组件 |

### 首次克隆与初始化

**macOS / Linux（Bash / Zsh）：**

```bash
# 1. 安装工作区依赖（严格锁定 lockfile）
pnpm install --frozen-lockfile

# 2. 初始化后端本地开发环境变量（按需修改 backend/.env）
cp backend/.env.example backend/.env

# 3. 启动全栈开发服务（后端 + 前端）
pnpm dev

# 如需同时监听构建 Chrome MV3 扩展：
pnpm dev -- --with-extension
```

**Windows（PowerShell）：**

```powershell
# 1. 安装工作区依赖（严格锁定 lockfile）
pnpm install --frozen-lockfile

# 2. 初始化后端本地开发环境变量（UTF-8 无 BOM）
Copy-Item backend\.env.example backend\.env -ErrorAction SilentlyContinue

# 3. 启动全栈开发服务（自动探测 $env:CARGO_HOME\bin 与 %USERPROFILE%\.cargo\bin）
pnpm dev

# 4. 统一升级工作区全部 6 处版本号并刷新 backend/Cargo.lock（可选 --dry-run 预览）
pnpm bump:version 2.1.0 --dry-run
```

Windows PowerShell 下 `scripts/dev-all.mjs` 会复用 `scripts/run-cargo.mjs` 自动探测 `$env:CARGO_HOME\bin` 与 `%USERPROFILE%\.cargo\bin` 并注入子进程 `PATH`，后端工作目录自动固定在 `backend/` 以隔离本地开发数据库与 Docker `./data`。

---

## 2. 仓库结构与单一真源原则

- `packages/shared/`：`@webdesk/shared` 跨端共享契约、存储键名、枚举与安全配额/限流常量；新增共享常量请同步更新 `scripts/check-shared-constants.mjs`。
- `docs/presets.json`：全栈唯一预置数据真源。修改后必须运行 `pnpm sync:presets` 同步更新前端首屏冷启动预设，并通过 `pnpm check:presets` 校验。
- `pnpm-workspace.yaml`：跨包共享的 npm 依赖必须统一在 `catalog:` 中声明，子包使用 `"catalog:"` 引用（由 `pnpm lint:web` 强制校验）。
- `rust-toolchain.toml`：Rust 工具链版本真源，与 `Dockerfile`、`.github/workflows/ci.yml`、`.github/workflows/release.yml` 保持一致（由 `pnpm lint:web` 自动校验）。

---

## 3. 编码与文本规范

1. **编码与行尾**：所有文本与源码文件严格使用 **UTF-8（无 BOM）** 与 **LF (`\n`)** 行尾（见 `.gitattributes`）。Shell 脚本（`*.sh`）禁止出现 CRLF。
2. **前端 / 扩展 / 脚本**：
   - 使用 TypeScript 严格模式，禁止 `any`、禁止 `eval` / `new Function` / `dangerouslySetInnerHTML`；
   - 遵循 `biome.json` 的 lint 与 format 规则，提交前运行 `pnpm lint:biome` 与 `pnpm format:check`。
3. **Rust 后端**：
   - 遵循 `cargo fmt --all`；
   - 通过 `cargo clippy --manifest-path backend/Cargo.toml --all-targets --locked -- -D warnings` 零警告门禁；
   - 所有依赖变更必须提交更新后的 `backend/Cargo.lock`。
4. **文档与配置同步**：
   - 新增/修改后端环境变量时，请同步更新 `.env.example`、`backend/.env.example`、`docker-compose.yml`、`docs/api-contract.md`、`README.md` 与 `README_EN.md`。
   - 新增/修改数据库迁移或接口契约时，请同步更新 `docs/api-contract.md`。

---

## 4. 提交前必跑门禁

在创建 Pull Request 前，请在仓库根目录执行全栈门禁确认全绿：

```bash
# 全栈一键总门禁（包含前端与扩展 Vitest DOM 测试）
pnpm check

# 构建并审计实验性 Firefox MV3 扩展（要求 Firefox >= 128.0）
pnpm build:firefox && pnpm audit:firefox

# 或按模块单独验证
pnpm check:presets
pnpm check:constants
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm audit:extension
```

---

## 5. Commit 与 Pull Request 规范

- 推荐使用 Conventional Commits 风格提交信息，例如：
  - `feat(widgets): add world clock timezone search`
  - `fix(backend): guard SSRF DNS resolver against trailing FQDN dot`
  - `chore(docker): add runtime-rootless build stage`
  - `docs: sync API contract with 0004 migration`
- 每个 PR 请聚焦单一目标主题，并在描述中说明：
  1. 改动动机与影响范围；
  2. 本地运行的验证命令及结果；
  3. 若涉及 UI 变更，建议附带浅色/深色模式截图；
  4. 若涉及安全或配置变更，明确列出升级注意事项。

安全漏洞请勿提 PR 或公开 Issue，请遵循 [SECURITY.md](SECURITY.md) 的私密披露流程。
