## 变更摘要 / Summary

请简述本次 Pull Request 的改动动机与核心变更内容。

## 影响范围 / Scope

- [ ] `backend/` (Rust API / SQLite / Security)
- [ ] `frontend/` (React SPA / Theme / Widgets)
- [ ] `extension/` (Chrome MV3 Extension / Bridge)
- [ ] `packages/shared/` (Shared Constants / Contracts)
- [ ] `scripts/` / `Dockerfile` / `.github/` (Infra & CI)
- [ ] `docs/` / `README*` (Documentation)

## 验证清单 / Verification Checklist

- [ ] 已运行 `pnpm check`（含 `check:presets`、`check:constants`、`fmt:backend`、`format:check`、`lint`、`typecheck`、`test`、`build`、`audit:extension`）
- [ ] 仅包含 UTF-8（无 BOM）文本文件，且 `.sh` 脚本严格使用 LF 行尾
- [ ] 若新增或修改环境变量，已同步更新 `.env.example`、`docker-compose.yml`、`docs/api-contract.md`、`README.md` 与 `README_EN.md`
- [ ] 若修改 `docs/presets.json`，已运行 `pnpm sync:presets` 并通过 `pnpm check:presets`
- [ ] 若涉及 UI 变更，已验证浅色 / 深色 / 日落主题显示效果

## 升级或破坏性变更说明 / Breaking Changes & Migration Notes

如无破坏性变更，请填写「无」。
