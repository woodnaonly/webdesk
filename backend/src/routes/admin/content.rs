use std::sync::Arc;

use axum::{
    extract::{Path as AxumPath, State},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{FromRow, QueryBuilder, Sqlite};
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppJson, AppQuery, AppResult},
    middleware::{AdminUser, ClientIp},
    models::{
        is_safe_css_color_or_gradient, is_safe_http_or_https_url, is_safe_relative_asset_path,
        validate_optional_css_color, AdminDirectoryCategoriesListResponse, AdminDirectoryCategory,
        AdminDirectoryCategoryInput, AdminDirectoryLink, AdminDirectoryLinkInput,
        AdminPaginatedResponse, AdminWallpaperInput, AdminWallpaperItem, ApiResponse, AppState,
        DeleteIdResponse, DirectoryLinkRow, WallpaperRow, MAX_URL_LENGTH,
    },
};

use super::{clamp_pagination, escape_like_pattern, record_audit_tx};

const MAX_CATEGORY_ID_CHARS: usize = 64;
const MAX_CATEGORY_NAME_CHARS: usize = 64;
const MAX_LINK_NAME_CHARS: usize = 100;
const MAX_LINK_DESC_CHARS: usize = 500;
const MAX_ROLE_TAG_CHARS: usize = 64;
const MAX_ICON_TEXT_CHARS: usize = 16;
const MAX_WALLPAPER_TITLE_CHARS: usize = 200;
const MAX_WALLPAPER_CATEGORY_CHARS: usize = 64;
const MAX_WALLPAPER_COPYRIGHT_CHARS: usize = 200;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminLinksQuery {
    #[serde(default)]
    category_id: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminWallpapersQuery {
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    page_size: Option<i64>,
}

#[derive(Debug, FromRow)]
struct CategoryWithCountRow {
    id: String,
    name: String,
    icon: Option<String>,
    sort_order: i64,
    link_count: i64,
}

/// Strictly validate CMS URLs: allow only `http://`, `https://`, or safe relative `/uploads/...`
/// paths; explicitly reject `javascript:`, `data:`, `vbscript:`, `file:`, and `idb://`.
fn validate_cms_url(raw: &str, field_label: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation_failed(format!(
            "{field_label}不能为空"
        )));
    }
    if trimmed.len() > MAX_URL_LENGTH {
        return Err(AppError::validation_failed(format!(
            "{field_label}长度不能超过 {MAX_URL_LENGTH} 个字符"
        )));
    }
    if is_safe_http_or_https_url(trimmed) || is_safe_relative_asset_path(trimmed) {
        Ok(trimmed.to_string())
    } else {
        Err(AppError::validation_failed(format!(
            "{field_label}仅支持 http://、https:// 或 /uploads/ 安全路径，禁止 javascript:/data: 等协议"
        )))
    }
}

/// Validate CMS icon value: `http://`, `https://`, `/uploads/...`, or plain icon slug/emoji.
/// Explicitly rejects `javascript:` and `data:` URIs.
fn validate_cms_icon(raw: Option<String>, field_label: &str) -> AppResult<Option<String>> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_URL_LENGTH {
        return Err(AppError::validation_failed(format!(
            "{field_label}长度不能超过 {MAX_URL_LENGTH} 个字符"
        )));
    }
    if is_safe_http_or_https_url(trimmed) || is_safe_relative_asset_path(trimmed) {
        return Ok(Some(trimmed.to_string()));
    }
    let is_plain_slug = trimmed.chars().count() <= 64
        && !trimmed.contains(':')
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains('<')
        && !trimmed.contains('>')
        && !trimmed.chars().any(|c| c.is_control() || c.is_whitespace());
    if is_plain_slug {
        Ok(Some(trimmed.to_string()))
    } else {
        Err(AppError::validation_failed(format!(
            "{field_label}格式不安全，仅支持 http://、https://、/uploads/ 或纯图标标识"
        )))
    }
}

fn validate_category_id(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_CATEGORY_ID_CHARS {
        return Err(AppError::validation_failed(format!(
            "分类 ID 长度需在 1~{MAX_CATEGORY_ID_CHARS} 之间"
        )));
    }
    if trimmed.starts_with("role:") {
        return Err(AppError::validation_failed(
            "分类 ID 不能使用保留前缀 role:",
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(AppError::validation_failed(
            "分类 ID 仅支持字母、数字、下划线和连字符",
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_short_text(
    raw: Option<String>,
    max_chars: usize,
    field_label: &str,
) -> AppResult<Option<String>> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_chars {
        return Err(AppError::validation_failed(format!(
            "{field_label}长度不能超过 {max_chars} 个字符"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

// ============================================================
// Directory Categories CMS
// ============================================================

pub async fn list_categories(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
) -> AppResult<Json<ApiResponse<AdminDirectoryCategoriesListResponse>>> {
    let rows: Vec<CategoryWithCountRow> = sqlx::query_as(
        r#"
        SELECT
            c.id,
            c.name,
            c.icon,
            c.sort_order,
            COUNT(l.id) AS link_count
        FROM directory_categories c
        LEFT JOIN directory_links l ON l.category_id = c.id
        WHERE c.kind = 'category'
        GROUP BY c.id
        ORDER BY c.sort_order ASC, c.id ASC
        "#,
    )
    .fetch_all(&state.read_db)
    .await?;

    let total = rows.len() as i64;
    let items = rows
        .into_iter()
        .map(|r| AdminDirectoryCategory {
            id: r.id,
            name: r.name,
            icon: r.icon,
            sort_order: r.sort_order,
            link_count: r.link_count,
        })
        .collect();

    Ok(ApiResponse::ok(AdminDirectoryCategoriesListResponse {
        items,
        total,
    }))
}

pub async fn create_category(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminDirectoryCategoryInput>,
) -> AppResult<Json<ApiResponse<AdminDirectoryCategory>>> {
    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > MAX_CATEGORY_NAME_CHARS {
        return Err(AppError::validation_failed(format!(
            "分类名称长度需在 1~{MAX_CATEGORY_NAME_CHARS} 个字符之间"
        )));
    }

    let id = match req.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => validate_category_id(custom)?,
        None => format!("cat-{}", &Uuid::new_v4().simple().to_string()[..12]),
    };

    let icon = validate_cms_icon(req.icon.flatten(), "分类图标")?;
    let sort_order = req.sort_order.unwrap_or(0);

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let insert_res = sqlx::query(
        r#"
        INSERT INTO directory_categories (id, name, kind, icon, sort_order)
        VALUES (?1, ?2, 'category', ?3, ?4)
        "#,
    )
    .bind(&id)
    .bind(name)
    .bind(&icon)
    .bind(sort_order)
    .execute(&mut *tx)
    .await;

    if let Err(err) = insert_res {
        if let sqlx::Error::Database(ref db_err) = err {
            if db_err.is_unique_violation() {
                let _ = tx.rollback().await;
                return Err(AppError::Conflict("分类 ID 已存在".to_string()));
            }
        }
        return Err(AppError::Database(err));
    }

    db::upsert_system_setting_tx(
        &mut tx,
        db::SEED_FLAG_DIRECTORY_CATEGORIES,
        "true",
        Some(&admin.username),
    )
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "directory.category.create",
        "directory_category",
        &id,
        &json!({ "name": name, "sortOrder": sort_order }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminDirectoryCategory {
        id,
        name: name.to_string(),
        icon,
        sort_order,
        link_count: 0,
    }))
}

pub async fn update_category(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppJson(req): AppJson<AdminDirectoryCategoryInput>,
) -> AppResult<Json<ApiResponse<AdminDirectoryCategory>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("分类不存在".to_string()));
    }

    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > MAX_CATEGORY_NAME_CHARS {
        return Err(AppError::validation_failed(format!(
            "分类名称长度需在 1~{MAX_CATEGORY_NAME_CHARS} 个字符之间"
        )));
    }

    let icon_patch = match req.icon {
        Some(inner) => Some(validate_cms_icon(inner, "分类图标")?),
        None => None,
    };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<(Option<String>, i64)> = sqlx::query_as(
        "SELECT icon, sort_order FROM directory_categories WHERE id = ?1 AND kind = 'category' LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((old_icon, old_sort_order)) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("分类不存在".to_string()));
    };

    let next_icon = icon_patch.unwrap_or(old_icon);
    let next_sort_order = req.sort_order.unwrap_or(old_sort_order);

    sqlx::query(
        r#"
        UPDATE directory_categories
        SET name = ?1, icon = ?2, sort_order = ?3
        WHERE id = ?4 AND kind = 'category'
        "#,
    )
    .bind(name)
    .bind(&next_icon)
    .bind(next_sort_order)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    let link_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM directory_links WHERE category_id = ?1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "directory.category.update",
        "directory_category",
        id,
        &json!({ "name": name, "sortOrder": next_sort_order }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminDirectoryCategory {
        id: id.to_string(),
        name: name.to_string(),
        icon: next_icon,
        sort_order: next_sort_order,
        link_count,
    }))
}

pub async fn delete_category(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("分类不存在".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing_name: Option<String> = sqlx::query_scalar(
        "SELECT name FROM directory_categories WHERE id = ?1 AND kind = 'category' LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(name) = existing_name else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("分类不存在".to_string()));
    };

    let deleted_links: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM directory_links WHERE category_id = ?1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;

    sqlx::query("DELETE FROM directory_categories WHERE id = ?1 AND kind = 'category'")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    db::upsert_system_setting_tx(
        &mut tx,
        db::SEED_FLAG_DIRECTORY_CATEGORIES,
        "true",
        Some(&admin.username),
    )
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "directory.category.delete",
        "directory_category",
        id,
        &json!({ "name": name, "cascadedLinks": deleted_links }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: id.to_string(),
    }))
}

// ============================================================
// Directory Links CMS
// ============================================================

fn link_row_to_dto(row: DirectoryLinkRow) -> AdminDirectoryLink {
    AdminDirectoryLink {
        id: row.id,
        name: row.name,
        url: row.url,
        description: row.description,
        category_id: row.category_id,
        role_tag: row.role_tag,
        icon: row.icon,
        bg_color: row.bg_color,
        icon_text: row.icon_text,
        sort_order: row.sort_order,
    }
}

fn push_link_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    category_id: &'a Option<String>,
    q_like: &'a Option<String>,
) {
    let mut has_where = false;
    let mut push_cond = |qb: &mut QueryBuilder<'a, Sqlite>| {
        if has_where {
            qb.push(" AND ");
        } else {
            qb.push(" WHERE ");
            has_where = true;
        }
    };

    if let Some(ref cat) = category_id {
        push_cond(qb);
        qb.push("category_id = ");
        qb.push_bind(cat.as_str());
    }

    if let Some(ref pattern) = q_like {
        push_cond(qb);
        qb.push("(name LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR url LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR description LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\')");
    }
}

pub async fn list_links(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminLinksQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminDirectoryLink>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);
    let category_id = params
        .category_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(ToString::to_string);
    let q_like = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(escape_like_pattern);

    let mut count_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM directory_links");
    push_link_filters(&mut count_qb, &category_id, &q_like);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        "SELECT id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order FROM directory_links",
    );
    push_link_filters(&mut list_qb, &category_id, &q_like);
    list_qb.push(" ORDER BY sort_order ASC, id ASC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<DirectoryLinkRow> = list_qb.build_query_as().fetch_all(&state.read_db).await?;

    Ok(ApiResponse::ok(AdminPaginatedResponse {
        items: rows.into_iter().map(link_row_to_dto).collect(),
        total,
        page,
        page_size,
    }))
}

pub async fn create_link(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminDirectoryLinkInput>,
) -> AppResult<Json<ApiResponse<AdminDirectoryLink>>> {
    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > MAX_LINK_NAME_CHARS {
        return Err(AppError::validation_failed(format!(
            "链接名称长度需在 1~{MAX_LINK_NAME_CHARS} 个字符之间"
        )));
    }
    let url = validate_cms_url(&req.url, "链接 URL")?;
    let description = req.description.unwrap_or_default().trim().to_string();
    if description.chars().count() > MAX_LINK_DESC_CHARS {
        return Err(AppError::validation_failed(format!(
            "链接描述长度不能超过 {MAX_LINK_DESC_CHARS} 个字符"
        )));
    }
    let category_id = req.category_id.trim();
    if category_id.is_empty() {
        return Err(AppError::validation_failed("必须指定所属分类"));
    }
    let role_tag =
        validate_optional_short_text(req.role_tag.flatten(), MAX_ROLE_TAG_CHARS, "角色标签")?;
    let icon = validate_cms_icon(req.icon.flatten(), "链接图标")?;
    let bg_color = match req.bg_color.flatten() {
        Some(raw) if !raw.trim().is_empty() => {
            validate_optional_css_color(&raw, "背景颜色").map_err(AppError::validation_failed)?;
            Some(raw.trim().to_string())
        }
        _ => None,
    };
    let icon_text =
        validate_optional_short_text(req.icon_text.flatten(), MAX_ICON_TEXT_CHARS, "图标文字")?;
    let sort_order = req.sort_order.unwrap_or(0);

    let id = format!("link-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let cat_exists: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM directory_categories WHERE id = ?1 AND kind = 'category' LIMIT 1",
    )
    .bind(category_id)
    .fetch_optional(&mut *tx)
    .await?;
    if cat_exists.is_none() {
        let _ = tx.rollback().await;
        return Err(AppError::validation_failed("指定的导航分类不存在"));
    }

    sqlx::query(
        r#"
        INSERT INTO directory_links
            (id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        "#,
    )
    .bind(&id)
    .bind(name)
    .bind(&url)
    .bind(&description)
    .bind(category_id)
    .bind(&role_tag)
    .bind(&icon)
    .bind(&bg_color)
    .bind(&icon_text)
    .bind(sort_order)
    .execute(&mut *tx)
    .await?;

    db::upsert_system_setting_tx(
        &mut tx,
        db::SEED_FLAG_DIRECTORY_LINKS,
        "true",
        Some(&admin.username),
    )
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "directory.link.create",
        "directory_link",
        &id,
        &json!({ "name": name, "url": url, "categoryId": category_id }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminDirectoryLink {
        id,
        name: name.to_string(),
        url,
        description,
        category_id: category_id.to_string(),
        role_tag,
        icon,
        bg_color,
        icon_text,
        sort_order,
    }))
}

pub async fn update_link(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppJson(req): AppJson<AdminDirectoryLinkInput>,
) -> AppResult<Json<ApiResponse<AdminDirectoryLink>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("导航链接不存在".to_string()));
    }

    let name = req.name.trim();
    if name.is_empty() || name.chars().count() > MAX_LINK_NAME_CHARS {
        return Err(AppError::validation_failed(format!(
            "链接名称长度需在 1~{MAX_LINK_NAME_CHARS} 个字符之间"
        )));
    }
    let url = validate_cms_url(&req.url, "链接 URL")?;
    let category_id = req.category_id.trim();
    if category_id.is_empty() {
        return Err(AppError::validation_failed("必须指定所属分类"));
    }

    let role_tag_patch = match req.role_tag {
        Some(inner) => Some(validate_optional_short_text(
            inner,
            MAX_ROLE_TAG_CHARS,
            "角色标签",
        )?),
        None => None,
    };
    let icon_patch = match req.icon {
        Some(inner) => Some(validate_cms_icon(inner, "链接图标")?),
        None => None,
    };
    let bg_color_patch = match req.bg_color {
        Some(None) => Some(None),
        Some(Some(raw)) if raw.trim().is_empty() => Some(None),
        Some(Some(raw)) => {
            validate_optional_css_color(&raw, "背景颜色").map_err(AppError::validation_failed)?;
            Some(Some(raw.trim().to_string()))
        }
        None => None,
    };
    let icon_text_patch = match req.icon_text {
        Some(inner) => Some(validate_optional_short_text(
            inner,
            MAX_ICON_TEXT_CHARS,
            "图标文字",
        )?),
        None => None,
    };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<DirectoryLinkRow> = sqlx::query_as(
        "SELECT id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order FROM directory_links WHERE id = ?1 LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(existing) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("导航链接不存在".to_string()));
    };

    let cat_exists: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM directory_categories WHERE id = ?1 AND kind = 'category' LIMIT 1",
    )
    .bind(category_id)
    .fetch_optional(&mut *tx)
    .await?;
    if cat_exists.is_none() {
        let _ = tx.rollback().await;
        return Err(AppError::validation_failed("指定的导航分类不存在"));
    }

    let next_description = match req.description {
        Some(desc) => {
            let trimmed = desc.trim();
            if trimmed.chars().count() > MAX_LINK_DESC_CHARS {
                let _ = tx.rollback().await;
                return Err(AppError::validation_failed(format!(
                    "链接描述长度不能超过 {MAX_LINK_DESC_CHARS} 个字符"
                )));
            }
            trimmed.to_string()
        }
        None => existing.description,
    };

    let next_role_tag = role_tag_patch.unwrap_or(existing.role_tag);
    let next_icon = icon_patch.unwrap_or(existing.icon);
    let next_bg_color = bg_color_patch.unwrap_or(existing.bg_color);
    let next_icon_text = icon_text_patch.unwrap_or(existing.icon_text);
    let next_sort_order = req.sort_order.unwrap_or(existing.sort_order);

    sqlx::query(
        r#"
        UPDATE directory_links
        SET name = ?1,
            url = ?2,
            description = ?3,
            category_id = ?4,
            role_tag = ?5,
            icon = ?6,
            bg_color = ?7,
            icon_text = ?8,
            sort_order = ?9
        WHERE id = ?10
        "#,
    )
    .bind(name)
    .bind(&url)
    .bind(&next_description)
    .bind(category_id)
    .bind(&next_role_tag)
    .bind(&next_icon)
    .bind(&next_bg_color)
    .bind(&next_icon_text)
    .bind(next_sort_order)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "directory.link.update",
        "directory_link",
        id,
        &json!({ "name": name, "url": url, "categoryId": category_id }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminDirectoryLink {
        id: id.to_string(),
        name: name.to_string(),
        url,
        description: next_description,
        category_id: category_id.to_string(),
        role_tag: next_role_tag,
        icon: next_icon,
        bg_color: next_bg_color,
        icon_text: next_icon_text,
        sort_order: next_sort_order,
    }))
}

pub async fn delete_link(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("导航链接不存在".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<(String, String)> =
        sqlx::query_as("SELECT name, url FROM directory_links WHERE id = ?1 LIMIT 1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;

    let Some((name, url)) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("导航链接不存在".to_string()));
    };

    sqlx::query("DELETE FROM directory_links WHERE id = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    db::upsert_system_setting_tx(
        &mut tx,
        db::SEED_FLAG_DIRECTORY_LINKS,
        "true",
        Some(&admin.username),
    )
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "directory.link.delete",
        "directory_link",
        id,
        &json!({ "name": name, "url": url }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: id.to_string(),
    }))
}

// ============================================================
// Wallpapers CMS
// ============================================================

fn wallpaper_row_to_dto(row: WallpaperRow) -> AdminWallpaperItem {
    AdminWallpaperItem {
        id: row.id,
        category: row.category,
        wallpaper_type: row.wallpaper_type,
        title: row.title,
        url: row.url,
        thumbnail: row.thumbnail,
        fallback_color: row.fallback_color,
        copyright: row.copyright,
        sort_order: row.sort_order,
    }
}

fn validate_wallpaper_url_by_type(wp_type: &str, raw_url: &str) -> AppResult<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation_failed("壁纸内容/URL 不能为空"));
    }
    match wp_type {
        "image" => validate_cms_url(trimmed, "壁纸图片 URL"),
        "solid" | "gradient" => {
            if is_safe_css_color_or_gradient(trimmed) {
                Ok(trimmed.to_string())
            } else {
                Err(AppError::validation_failed(
                    "纯色/渐变壁纸值包含不安全的 CSS 格式",
                ))
            }
        }
        _ => Err(AppError::validation_failed(
            "壁纸类型仅支持 image、solid 或 gradient",
        )),
    }
}

fn push_wallpaper_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    category: &'a Option<String>,
    q_like: &'a Option<String>,
) {
    let mut has_where = false;
    let mut push_cond = |qb: &mut QueryBuilder<'a, Sqlite>| {
        if has_where {
            qb.push(" AND ");
        } else {
            qb.push(" WHERE ");
            has_where = true;
        }
    };

    if let Some(ref cat) = category {
        push_cond(qb);
        qb.push("category = ");
        qb.push_bind(cat.as_str());
    }

    if let Some(ref pattern) = q_like {
        push_cond(qb);
        qb.push("(title LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR url LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\' OR COALESCE(copyright, '') LIKE ");
        qb.push_bind(pattern.as_str());
        qb.push(" ESCAPE '\\')");
    }
}

pub async fn list_wallpapers(
    State(state): State<Arc<AppState>>,
    _admin: AdminUser,
    AppQuery(params): AppQuery<AdminWallpapersQuery>,
) -> AppResult<Json<ApiResponse<AdminPaginatedResponse<AdminWallpaperItem>>>> {
    let (page, page_size, offset) = clamp_pagination(params.page, params.page_size);
    let category = params
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(ToString::to_string);
    let q_like = params
        .q
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(escape_like_pattern);

    let mut count_qb: QueryBuilder<'_, Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM wallpapers");
    push_wallpaper_filters(&mut count_qb, &category, &q_like);
    let total: i64 = count_qb
        .build_query_scalar()
        .fetch_one(&state.read_db)
        .await?;

    let mut list_qb: QueryBuilder<'_, Sqlite> = QueryBuilder::new(
        "SELECT id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order FROM wallpapers",
    );
    push_wallpaper_filters(&mut list_qb, &category, &q_like);
    list_qb.push(" ORDER BY category ASC, sort_order ASC, id ASC LIMIT ");
    list_qb.push_bind(page_size);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<WallpaperRow> = list_qb.build_query_as().fetch_all(&state.read_db).await?;

    Ok(ApiResponse::ok(AdminPaginatedResponse {
        items: rows.into_iter().map(wallpaper_row_to_dto).collect(),
        total,
        page,
        page_size,
    }))
}

pub async fn create_wallpaper(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AppJson(req): AppJson<AdminWallpaperInput>,
) -> AppResult<Json<ApiResponse<AdminWallpaperItem>>> {
    let category = req.category.trim();
    if category.is_empty()
        || category.len() > MAX_WALLPAPER_CATEGORY_CHARS
        || !category
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(AppError::validation_failed(
            "壁纸分类仅支持 1~64 位字母、数字、下划线或连字符",
        ));
    }

    let wp_type = req.wallpaper_type.trim();
    let title = req.title.trim();
    if title.is_empty() || title.chars().count() > MAX_WALLPAPER_TITLE_CHARS {
        return Err(AppError::validation_failed(format!(
            "壁纸标题长度需在 1~{MAX_WALLPAPER_TITLE_CHARS} 个字符之间"
        )));
    }

    let url = validate_wallpaper_url_by_type(wp_type, &req.url)?;
    let thumbnail = match req.thumbnail.flatten() {
        Some(raw) if !raw.trim().is_empty() => Some(validate_cms_url(&raw, "缩略图 URL")?),
        _ => None,
    };
    let fallback_color = match req.fallback_color.flatten() {
        Some(raw) if !raw.trim().is_empty() => {
            validate_optional_css_color(&raw, "兜底背景色").map_err(AppError::validation_failed)?;
            Some(raw.trim().to_string())
        }
        _ => None,
    };
    let copyright = validate_optional_short_text(
        req.copyright.flatten(),
        MAX_WALLPAPER_COPYRIGHT_CHARS,
        "版权信息",
    )?;
    let sort_order = req.sort_order.unwrap_or(0);

    let id = format!("wp-{}", &Uuid::new_v4().simple().to_string()[..12]);
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    sqlx::query(
        r#"
        INSERT INTO wallpapers
            (id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
        "#,
    )
    .bind(&id)
    .bind(category)
    .bind(wp_type)
    .bind(title)
    .bind(&url)
    .bind(&thumbnail)
    .bind(&fallback_color)
    .bind(&copyright)
    .bind(sort_order)
    .execute(&mut *tx)
    .await?;

    db::upsert_system_setting_tx(
        &mut tx,
        db::SEED_FLAG_WALLPAPERS,
        "true",
        Some(&admin.username),
    )
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "wallpaper.create",
        "wallpaper",
        &id,
        &json!({ "title": title, "category": category, "type": wp_type }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminWallpaperItem {
        id,
        category: category.to_string(),
        wallpaper_type: wp_type.to_string(),
        title: title.to_string(),
        url,
        thumbnail,
        fallback_color,
        copyright,
        sort_order,
    }))
}

pub async fn update_wallpaper(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
    AppJson(req): AppJson<AdminWallpaperInput>,
) -> AppResult<Json<ApiResponse<AdminWallpaperItem>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("壁纸不存在".to_string()));
    }

    let category = req.category.trim();
    if category.is_empty()
        || category.len() > MAX_WALLPAPER_CATEGORY_CHARS
        || !category
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(AppError::validation_failed(
            "壁纸分类仅支持 1~64 位字母、数字、下划线或连字符",
        ));
    }

    let wp_type = req.wallpaper_type.trim();
    let title = req.title.trim();
    if title.is_empty() || title.chars().count() > MAX_WALLPAPER_TITLE_CHARS {
        return Err(AppError::validation_failed(format!(
            "壁纸标题长度需在 1~{MAX_WALLPAPER_TITLE_CHARS} 个字符之间"
        )));
    }

    let url = validate_wallpaper_url_by_type(wp_type, &req.url)?;
    let thumbnail_patch = match req.thumbnail {
        Some(None) => Some(None),
        Some(Some(raw)) if raw.trim().is_empty() => Some(None),
        Some(Some(raw)) => Some(Some(validate_cms_url(&raw, "缩略图 URL")?)),
        None => None,
    };
    let fallback_patch = match req.fallback_color {
        Some(None) => Some(None),
        Some(Some(raw)) if raw.trim().is_empty() => Some(None),
        Some(Some(raw)) => {
            validate_optional_css_color(&raw, "兜底背景色").map_err(AppError::validation_failed)?;
            Some(Some(raw.trim().to_string()))
        }
        None => None,
    };
    let copyright_patch = match req.copyright {
        Some(inner) => Some(validate_optional_short_text(
            inner,
            MAX_WALLPAPER_COPYRIGHT_CHARS,
            "版权信息",
        )?),
        None => None,
    };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<WallpaperRow> = sqlx::query_as(
        "SELECT id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order FROM wallpapers WHERE id = ?1 LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(existing) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("壁纸不存在".to_string()));
    };

    let next_thumbnail = thumbnail_patch.unwrap_or(existing.thumbnail);
    let next_fallback = fallback_patch.unwrap_or(existing.fallback_color);
    let next_copyright = copyright_patch.unwrap_or(existing.copyright);
    let next_sort_order = req.sort_order.unwrap_or(existing.sort_order);

    sqlx::query(
        r#"
        UPDATE wallpapers
        SET category = ?1,
            type = ?2,
            title = ?3,
            url = ?4,
            thumbnail = ?5,
            fallback_color = ?6,
            copyright = ?7,
            sort_order = ?8
        WHERE id = ?9
        "#,
    )
    .bind(category)
    .bind(wp_type)
    .bind(title)
    .bind(&url)
    .bind(&next_thumbnail)
    .bind(&next_fallback)
    .bind(&next_copyright)
    .bind(next_sort_order)
    .bind(id)
    .execute(&mut *tx)
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "wallpaper.update",
        "wallpaper",
        id,
        &json!({ "title": title, "category": category, "type": wp_type }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(AdminWallpaperItem {
        id: id.to_string(),
        category: category.to_string(),
        wallpaper_type: wp_type.to_string(),
        title: title.to_string(),
        url,
        thumbnail: next_thumbnail,
        fallback_color: next_fallback,
        copyright: next_copyright,
        sort_order: next_sort_order,
    }))
}

pub async fn delete_wallpaper(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    admin: AdminUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(AppError::NotFound("壁纸不存在".to_string()));
    }

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing: Option<(String, String)> =
        sqlx::query_as("SELECT title, category FROM wallpapers WHERE id = ?1 LIMIT 1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;

    let Some((title, category)) = existing else {
        let _ = tx.rollback().await;
        return Err(AppError::NotFound("壁纸不存在".to_string()));
    };

    sqlx::query("DELETE FROM wallpapers WHERE id = ?1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    db::upsert_system_setting_tx(
        &mut tx,
        db::SEED_FLAG_WALLPAPERS,
        "true",
        Some(&admin.username),
    )
    .await?;

    record_audit_tx(
        &mut tx,
        &admin,
        &client_ip,
        "wallpaper.delete",
        "wallpaper",
        id,
        &json!({ "title": title, "category": category }),
    )
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(DeleteIdResponse {
        deleted: true,
        id: id.to_string(),
    }))
}
