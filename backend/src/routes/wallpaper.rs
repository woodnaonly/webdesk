use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    routing::{delete, get},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppJson, AppQuery, AppResult},
    infra::{tiered_cache::CacheLookupOptions, TieredCache},
    middleware::auth::AuthUser,
    models::{
        validate_safe_wallpaper_value, ApiResponse, AppState, DeleteIdResponse, WallpaperFavorite,
        WallpaperFavoriteRow, WallpaperItem, WallpaperRow,
    },
    net_guard::{read_json_capped, DEFAULT_UPSTREAM_MAX_BYTES},
};

const BING_CACHE_KEY: &str = "wallpapers:bing:zh-CN";
const BING_CACHE_TTL_SECS: i64 = 6 * 3600;
const BING_TIMEOUT_SECS: u64 = 5;
const MAX_FAVORITE_TITLE_CHARS: usize = 200;
const MAX_WALLPAPER_CATEGORY_CHARS: usize = 64;
pub const MAX_WALLPAPER_FAVORITE_ID_CHARS: usize = 128;
pub const MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES: usize = 64 * 1024;
pub const MAX_WALLPAPER_FAVORITES_PER_USER: i64 = 1000;
pub const MAX_WALLPAPER_FAVORITES_TOTAL_BYTES: i64 = 4 * 1024 * 1024;
const WALLPAPER_FAV_WRITE_RATE_LIMIT_PER_MIN: usize = 60;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/wallpapers/categories", get(get_categories))
        .route("/wallpapers/list", get(get_wallpapers))
        .route(
            "/wallpapers/favorites",
            get(list_favorites).post(add_favorite),
        )
        .route("/wallpapers/favorites/{id}", delete(delete_favorite))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WallpaperCategory {
    id: &'static str,
    name: &'static str,
    sort_order: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WallpaperCategoriesResponse {
    categories: Vec<WallpaperCategory>,
}

async fn get_categories() -> Json<ApiResponse<WallpaperCategoriesResponse>> {
    ApiResponse::ok(WallpaperCategoriesResponse {
        categories: vec![
            WallpaperCategory {
                id: "bing",
                name: "必应每日 4K",
                sort_order: 1,
            },
            WallpaperCategory {
                id: "curated",
                name: "精选推荐",
                sort_order: 2,
            },
            WallpaperCategory {
                id: "scenery",
                name: "风景",
                sort_order: 3,
            },
            WallpaperCategory {
                id: "minimal",
                name: "极简",
                sort_order: 4,
            },
            WallpaperCategory {
                id: "cyber",
                name: "赛博",
                sort_order: 5,
            },
            WallpaperCategory {
                id: "nature",
                name: "自然",
                sort_order: 6,
            },
            WallpaperCategory {
                id: "solid",
                name: "纯色渐变",
                sort_order: 7,
            },
        ],
    })
}

#[derive(Debug, Deserialize)]
struct WallpaperListQuery {
    #[serde(default)]
    category: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WallpaperListResponse {
    category: String,
    items: Vec<WallpaperItem>,
}

async fn get_wallpapers(
    State(state): State<Arc<AppState>>,
    AppQuery(params): AppQuery<WallpaperListQuery>,
) -> AppResult<(HeaderMap, Json<ApiResponse<WallpaperListResponse>>)> {
    let raw_cat = params
        .category
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "curated".to_string());

    if raw_cat.chars().count() > MAX_WALLPAPER_CATEGORY_CHARS {
        return Err(AppError::BadRequest(format!(
            "壁纸分类参数长度不能超过 {MAX_WALLPAPER_CATEGORY_CHARS} 个字符"
        )));
    }

    let category = match raw_cat.as_str() {
        "scenic" => "scenery".to_string(),
        other => other.to_string(),
    };

    let mut headers = HeaderMap::new();
    if category == "bing" {
        let items = fetch_bing_wallpapers_with_fallback(&state).await?;
        return Ok((
            headers,
            ApiResponse::ok(WallpaperListResponse { category, items }),
        ));
    }

    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=300"),
    );

    let rows: Vec<WallpaperRow> = if category == "all" {
        sqlx::query_as(
            r#"
            SELECT id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order
            FROM wallpapers
            ORDER BY sort_order ASC, id ASC
            "#,
        )
        .fetch_all(&state.read_db)
        .await?
    } else {
        sqlx::query_as(
            r#"
            SELECT id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order
            FROM wallpapers
            WHERE category = ?1
            ORDER BY sort_order ASC, id ASC
            "#,
        )
        .bind(&category)
        .fetch_all(&state.read_db)
        .await?
    };

    let items: Vec<WallpaperItem> = rows.into_iter().map(WallpaperItem::from).collect();
    Ok((
        headers,
        ApiResponse::ok(WallpaperListResponse { category, items }),
    ))
}

const BING_UPSTREAM_SERVICE: &str = "bing_wallpaper";

async fn fetch_bing_wallpapers_with_fallback(state: &AppState) -> AppResult<Vec<WallpaperItem>> {
    let tiered = TieredCache::new(state);
    if let Some(items) = tiered
        .get_or_load_with(
            BING_CACHE_KEY,
            CacheLookupOptions {
                force_refresh: false,
                stale_if_error: true,
            },
            || async {
                if state.upstream_breaker.is_open(BING_UPSTREAM_SERVICE) {
                    return None;
                }
                match fetch_bing_upstream(&state.http_client).await {
                    Some(items) if !items.is_empty() => {
                        state.upstream_breaker.record_success(BING_UPSTREAM_SERVICE);
                        Some((items, BING_CACHE_TTL_SECS, BING_CACHE_TTL_SECS))
                    }
                    _ => {
                        state
                            .upstream_breaker
                            .record_default_failure(BING_UPSTREAM_SERVICE);
                        None
                    }
                }
            },
        )
        .await
    {
        if !items.is_empty() {
            return Ok(items);
        }
    }

    // Graceful fallback to curated scenic wallpapers in DB when Bing is unreachable
    let rows: Vec<WallpaperRow> = sqlx::query_as(
        r#"
        SELECT id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order
        FROM wallpapers
        WHERE category != 'solid'
        ORDER BY sort_order ASC, id ASC
        LIMIT 8
        "#,
    )
    .fetch_all(&state.read_db)
    .await?;

    Ok(rows.into_iter().map(WallpaperItem::from).collect())
}

async fn fetch_bing_upstream(client: &reqwest::Client) -> Option<Vec<WallpaperItem>> {
    let url = "https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN";
    let resp = client
        .get(url)
        .timeout(Duration::from_secs(BING_TIMEOUT_SECS))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let body: Value = read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES)
        .await
        .ok()?;
    let images = body.get("images")?.as_array()?;

    let mut items = Vec::with_capacity(images.len());
    for (idx, img) in images.iter().enumerate() {
        let enddate = img
            .get("enddate")
            .and_then(|v| v.as_str())
            .unwrap_or("today");
        let urlbase = img.get("urlbase").and_then(|v| v.as_str());
        let raw_url = img.get("url").and_then(|v| v.as_str());

        let (uhd_url, thumb_url) = match (urlbase, raw_url) {
            (Some(base), _) if !base.is_empty() => (
                format!("https://cn.bing.com{base}_UHD.jpg"),
                format!("https://cn.bing.com{base}_1920x1080.jpg"),
            ),
            (_, Some(u)) if !u.is_empty() => {
                let full = if u.starts_with("http") {
                    u.to_string()
                } else {
                    format!("https://cn.bing.com{u}")
                };
                (full.clone(), full)
            }
            _ => continue,
        };

        let copyright = img
            .get("copyright")
            .and_then(|v| v.as_str())
            .map(ToString::to_string);
        let title = img
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                copyright
                    .as_deref()
                    .and_then(|c| c.split('(').next())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| format!("必应每日壁纸 #{}", idx + 1));

        items.push(WallpaperItem {
            id: format!("bing-{enddate}-{idx}"),
            category: "bing".to_string(),
            wallpaper_type: "image".to_string(),
            title,
            url: uhd_url,
            thumbnail: Some(thumb_url),
            fallback_color: Some("#1e293b".to_string()),
            copyright,
        });
    }

    Some(items)
}

#[derive(Debug, Default, Deserialize)]
struct WallpaperFavoritesQuery {
    #[serde(default)]
    limit: Option<i64>,
    #[serde(default)]
    offset: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WallpaperFavoritesResponse {
    items: Vec<WallpaperFavorite>,
    total: i64,
    limit: i64,
    offset: i64,
    has_more: bool,
}

pub(crate) fn is_data_image_uri(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed
        .as_bytes()
        .get(..11)
        .is_some_and(|b| b.eq_ignore_ascii_case(b"data:image/"))
}

async fn list_favorites(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppQuery(params): AppQuery<WallpaperFavoritesQuery>,
) -> AppResult<Json<ApiResponse<WallpaperFavoritesResponse>>> {
    let limit = params
        .limit
        .unwrap_or(MAX_WALLPAPER_FAVORITES_PER_USER)
        .clamp(1, MAX_WALLPAPER_FAVORITES_PER_USER);
    let offset = params.offset.unwrap_or(0).max(0);

    let total: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM wallpaper_favorites WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_one(&state.read_db)
            .await?;

    let rows: Vec<WallpaperFavoriteRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, wallpaper_id, type, url, thumbnail, title, created_at
        FROM wallpaper_favorites
        WHERE user_id = ?1
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?2 OFFSET ?3
        "#,
    )
    .bind(&auth.user_id)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.read_db)
    .await?;

    let items: Vec<WallpaperFavorite> = rows.into_iter().map(WallpaperFavorite::from).collect();
    let has_more = offset.saturating_add(items.len() as i64) < total;

    Ok(ApiResponse::ok(WallpaperFavoritesResponse {
        items,
        total,
        limit,
        offset,
        has_more,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddWallpaperFavoriteRequest {
    #[serde(default)]
    wallpaper_id: Option<String>,
    #[serde(rename = "type")]
    wallpaper_type: String,
    url: String,
    #[serde(default)]
    thumbnail: Option<String>,
    #[serde(default)]
    title: Option<String>,
}

async fn add_favorite(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<AddWallpaperFavoriteRequest>,
) -> AppResult<Json<ApiResponse<WallpaperFavorite>>> {
    if !state.write_rate_limiter.check_and_record(
        &format!("wallpaper_fav_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        WALLPAPER_FAV_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "wallpapers.favorites.rate_limited",
            user_id = %auth.user_id,
            "Wallpaper favorite write rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "壁纸收藏操作过于频繁，请稍后再试".to_string(),
        ));
    }

    let sanitized_wallpaper_id = match req.wallpaper_id.as_deref().map(str::trim) {
        Some(wid) if !wid.is_empty() => {
            if wid.chars().count() > MAX_WALLPAPER_FAVORITE_ID_CHARS
                || wid.chars().any(|c| c.is_control())
            {
                return Err(AppError::BadRequest(format!(
                    "壁纸 ID 长度不能超过 {MAX_WALLPAPER_FAVORITE_ID_CHARS} 个字符且不能包含控制字符"
                )));
            }
            Some(wid.to_string())
        }
        _ => None,
    };

    let url = req.url.trim().to_string();
    if url.is_empty() {
        return Err(AppError::BadRequest("壁纸 url 不能为空".to_string()));
    }

    let wp_type = req.wallpaper_type.trim().to_ascii_lowercase();
    if !matches!(wp_type.as_str(), "image" | "solid" | "gradient" | "bing") {
        return Err(AppError::BadRequest(
            "壁纸类型仅支持 image、solid、gradient 或 bing".to_string(),
        ));
    }

    if is_data_image_uri(&url) && url.len() > MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES {
        return Err(AppError::PayloadTooLarge(format!(
            "收藏壁纸内联图片大小不能超过 {}KB",
            MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES / 1024
        )));
    }

    validate_safe_wallpaper_value(&url, Some(wp_type.as_str()), "壁纸 url")
        .map_err(AppError::BadRequest)?;

    let sanitized_thumbnail = match req.thumbnail.as_deref().map(str::trim) {
        Some(thumb) if !thumb.is_empty() => {
            if is_data_image_uri(thumb) && thumb.len() > MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES {
                return Err(AppError::PayloadTooLarge(format!(
                    "收藏壁纸缩略图内联图片大小不能超过 {}KB",
                    MAX_WALLPAPER_FAVORITE_DATA_IMAGE_BYTES / 1024
                )));
            }
            validate_safe_wallpaper_value(thumb, None, "壁纸缩略图")
                .map_err(AppError::BadRequest)?;
            Some(thumb.to_string())
        }
        _ => None,
    };

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("收藏壁纸")
        .to_string();
    if title.chars().count() > MAX_FAVORITE_TITLE_CHARS {
        return Err(AppError::BadRequest(format!(
            "壁纸标题长度不能超过 {MAX_FAVORITE_TITLE_CHARS} 个字符"
        )));
    }

    let id = Uuid::new_v4().to_string();
    let created_at = db::utc_now_rfc3339();

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let existing_row: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT wallpaper_id, thumbnail FROM wallpaper_favorites WHERE user_id = ?1 AND url = ?2 LIMIT 1",
    )
    .bind(&auth.user_id)
    .bind(&url)
    .fetch_optional(&mut *tx)
    .await?;

    if existing_row.is_none() {
        let fav_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM wallpaper_favorites WHERE user_id = ?1")
                .bind(&auth.user_id)
                .fetch_one(&mut *tx)
                .await?;
        if fav_count >= MAX_WALLPAPER_FAVORITES_PER_USER {
            let _ = tx.rollback().await;
            return Err(AppError::quota_exceeded_with_status(
                StatusCode::BAD_REQUEST,
                format!(
                    "壁纸收藏数量已达上限（最多 {MAX_WALLPAPER_FAVORITES_PER_USER} 张），请清理后再试"
                ),
            ));
        }
    }

    // Check total byte footprint across all user favorites (excluding the existing row being updated, if any)
    let other_total_bytes: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(
            SUM(
                LENGTH(CAST(url AS BLOB))
                + LENGTH(CAST(COALESCE(thumbnail, '') AS BLOB))
                + LENGTH(CAST(title AS BLOB))
                + LENGTH(CAST(COALESCE(wallpaper_id, '') AS BLOB))
            ),
            0
        )
        FROM wallpaper_favorites
        WHERE user_id = ?1 AND url != ?2
        "#,
    )
    .bind(&auth.user_id)
    .bind(&url)
    .fetch_one(&mut *tx)
    .await?;

    let effective_wallpaper_id_len = sanitized_wallpaper_id
        .as_deref()
        .or_else(|| existing_row.as_ref().and_then(|(wid, _)| wid.as_deref()))
        .map_or(0, str::len);
    let effective_thumbnail_len = sanitized_thumbnail
        .as_deref()
        .or_else(|| {
            existing_row
                .as_ref()
                .and_then(|(_, thumb)| thumb.as_deref())
        })
        .map_or(0, str::len);
    let incoming_row_bytes =
        (url.len() + effective_thumbnail_len + title.len() + effective_wallpaper_id_len) as i64;

    if other_total_bytes.saturating_add(incoming_row_bytes) > MAX_WALLPAPER_FAVORITES_TOTAL_BYTES {
        let _ = tx.rollback().await;
        return Err(AppError::quota_exceeded(format!(
            "壁纸收藏总存储容量已达上限（最多 {}MB），请清理后再试",
            MAX_WALLPAPER_FAVORITES_TOTAL_BYTES / (1024 * 1024)
        )));
    }

    let row: WallpaperFavoriteRow = sqlx::query_as(
        r#"
        INSERT INTO wallpaper_favorites (id, user_id, wallpaper_id, type, url, thumbnail, title, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        ON CONFLICT(user_id, url) DO UPDATE SET
            wallpaper_id = COALESCE(excluded.wallpaper_id, wallpaper_favorites.wallpaper_id),
            type = excluded.type,
            thumbnail = COALESCE(excluded.thumbnail, wallpaper_favorites.thumbnail),
            title = excluded.title
        RETURNING id, user_id, wallpaper_id, type, url, thumbnail, title, created_at
        "#,
    )
    .bind(&id)
    .bind(&auth.user_id)
    .bind(&sanitized_wallpaper_id)
    .bind(&wp_type)
    .bind(&url)
    .bind(&sanitized_thumbnail)
    .bind(&title)
    .bind(&created_at)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(ApiResponse::ok(WallpaperFavorite::from(row)))
}

async fn delete_favorite(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    if !state.write_rate_limiter.check_and_record(
        &format!("wallpaper_fav_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        WALLPAPER_FAV_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "wallpapers.favorites.delete.rate_limited",
            user_id = %auth.user_id,
            "Wallpaper favorite delete rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "壁纸收藏操作过于频繁，请稍后再试".to_string(),
        ));
    }

    let result = sqlx::query(
        "DELETE FROM wallpaper_favorites WHERE (id = ?1 OR wallpaper_id = ?1) AND user_id = ?2",
    )
    .bind(&id)
    .bind(&auth.user_id)
    .execute(&state.db)
    .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("壁纸收藏不存在".to_string()));
    }

    Ok(ApiResponse::ok(DeleteIdResponse { deleted: true, id }))
}
