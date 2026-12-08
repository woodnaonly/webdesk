use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppJson, AppQuery, AppResult},
    middleware::auth::AuthUser,
    models::{
        ApiResponse, AppState, DeleteIdResponse, WallpaperFavorite, WallpaperFavoriteRow,
        WallpaperItem, WallpaperRow,
    },
};

const BING_CACHE_KEY: &str = "wallpapers:bing:zh-CN";
const BING_CACHE_TTL_SECS: i64 = 6 * 3600;
const BING_TIMEOUT_SECS: u64 = 5;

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
) -> AppResult<Json<ApiResponse<WallpaperListResponse>>> {
    let raw_cat = params
        .category
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "curated".to_string());

    let category = match raw_cat.as_str() {
        "scenic" => "scenery".to_string(),
        other => other.to_string(),
    };

    if category == "bing" {
        let items = fetch_bing_wallpapers_with_fallback(&state).await?;
        return Ok(ApiResponse::ok(WallpaperListResponse { category, items }));
    }

    let rows: Vec<WallpaperRow> = if category == "all" {
        sqlx::query_as(
            r#"
            SELECT id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order
            FROM wallpapers
            ORDER BY sort_order ASC, id ASC
            "#,
        )
        .fetch_all(&state.db)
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
        .fetch_all(&state.db)
        .await?
    };

    let items: Vec<WallpaperItem> = rows.into_iter().map(WallpaperItem::from).collect();
    Ok(ApiResponse::ok(WallpaperListResponse { category, items }))
}

async fn fetch_bing_wallpapers_with_fallback(state: &AppState) -> AppResult<Vec<WallpaperItem>> {
    if let Some(val) = state.mem_cache_get(BING_CACHE_KEY).await {
        if let Ok(items) = serde_json::from_value::<Vec<WallpaperItem>>(val) {
            if !items.is_empty() {
                return Ok(items);
            }
        }
    }

    if let Some(raw) = db::cache_get(&state.db, BING_CACHE_KEY).await {
        if let Ok(items) = serde_json::from_str::<Vec<WallpaperItem>>(&raw) {
            if !items.is_empty() {
                if let Ok(val) = serde_json::to_value(&items) {
                    state
                        .mem_cache_set(BING_CACHE_KEY.to_string(), val, BING_CACHE_TTL_SECS)
                        .await;
                }
                return Ok(items);
            }
        }
    }

    if let Some(items) = fetch_bing_upstream(&state.http_client).await {
        if !items.is_empty() {
            if let Ok(raw) = serde_json::to_string(&items) {
                let _ = db::cache_set(&state.db, BING_CACHE_KEY, &raw, BING_CACHE_TTL_SECS).await;
            }
            if let Ok(val) = serde_json::to_value(&items) {
                state
                    .mem_cache_set(BING_CACHE_KEY.to_string(), val, BING_CACHE_TTL_SECS)
                    .await;
            }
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
    .fetch_all(&state.db)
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

    let body: Value = resp.json().await.ok()?;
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WallpaperFavoritesResponse {
    items: Vec<WallpaperFavorite>,
}

async fn list_favorites(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<WallpaperFavoritesResponse>>> {
    let rows: Vec<WallpaperFavoriteRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, wallpaper_id, type, url, thumbnail, title, created_at
        FROM wallpaper_favorites
        WHERE user_id = ?1
        ORDER BY created_at DESC, rowid DESC
        "#,
    )
    .bind(&auth.user_id)
    .fetch_all(&state.db)
    .await?;

    let items = rows.into_iter().map(WallpaperFavorite::from).collect();
    Ok(ApiResponse::ok(WallpaperFavoritesResponse { items }))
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

    let title = req
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("收藏壁纸")
        .to_string();

    let id = Uuid::new_v4().to_string();
    let created_at = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO wallpaper_favorites (id, user_id, wallpaper_id, type, url, thumbnail, title, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        ON CONFLICT(user_id, url) DO UPDATE SET
            wallpaper_id = COALESCE(excluded.wallpaper_id, wallpaper_favorites.wallpaper_id),
            type = excluded.type,
            thumbnail = COALESCE(excluded.thumbnail, wallpaper_favorites.thumbnail),
            title = excluded.title
        "#,
    )
    .bind(&id)
    .bind(&auth.user_id)
    .bind(&req.wallpaper_id)
    .bind(&wp_type)
    .bind(&url)
    .bind(&req.thumbnail)
    .bind(&title)
    .bind(&created_at)
    .execute(&state.db)
    .await?;

    let row: WallpaperFavoriteRow = sqlx::query_as(
        r#"
        SELECT id, user_id, wallpaper_id, type, url, thumbnail, title, created_at
        FROM wallpaper_favorites
        WHERE user_id = ?1 AND url = ?2
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .bind(&url)
    .fetch_one(&state.db)
    .await?;

    Ok(ApiResponse::ok(WallpaperFavorite::from(row)))
}

async fn delete_favorite(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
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
