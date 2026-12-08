use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    extract::{ConnectInfo, State},
    http::HeaderMap,
    Extension, Json,
};
use chrono::{Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    db,
    error::{AppError, AppQuery, AppResult},
    middleware::auth::OptionalAuthUser,
    models::{ApiResponse, AppState, MAX_MEMORY_CACHE_TTL_SECS},
    net_guard,
    utils::{encode_uri_component, extract_client_ip, normalize_rate_limit_ip},
};

const HOT_MEM_CACHE_TTL_SECS: i64 = 15 * 60;
const HOT_DB_CACHE_TTL_SECS: i64 = 30 * 60;
const HOT_TIMEOUT_SECS: u64 = 6;
const HOT_MAX_ITEMS: usize = 30;
const HOT_RATE_LIMIT_PER_MIN: usize = 60;
const HOT_FORCE_REFRESH_RATE_LIMIT_PER_MIN: usize = 8;
const HOT_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Deserialize)]
pub(crate) struct HotListQuery {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    refresh: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotListItem {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotListResponse {
    pub source: String,
    pub source_name: String,
    pub updated_at: String,
    pub items: Vec<HotListItem>,
}

#[derive(Debug, Clone, Copy)]
pub struct HotSourceMeta {
    pub id: &'static str,
    pub name: &'static str,
    pub daily_hot_routes: &'static [&'static str],
}

pub fn resolve_hot_source(raw: Option<&str>) -> AppResult<HotSourceMeta> {
    let normalized = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("github")
        .to_ascii_lowercase();

    match normalized.as_str() {
        "github" => Ok(HotSourceMeta {
            id: "github",
            name: "GitHub Trending",
            daily_hot_routes: &["github", "hellogithub"],
        }),
        "hackernews" => Ok(HotSourceMeta {
            id: "hackernews",
            name: "Hacker News",
            daily_hot_routes: &["hackernews"],
        }),
        "v2ex" => Ok(HotSourceMeta {
            id: "v2ex",
            name: "V2EX 热门",
            daily_hot_routes: &["v2ex"],
        }),
        "bilibili" => Ok(HotSourceMeta {
            id: "bilibili",
            name: "哔哩哔哩热榜",
            daily_hot_routes: &["bilibili"],
        }),
        "juejin" => Ok(HotSourceMeta {
            id: "juejin",
            name: "稀土掘金",
            daily_hot_routes: &["juejin"],
        }),
        "sspai" => Ok(HotSourceMeta {
            id: "sspai",
            name: "少数派",
            daily_hot_routes: &["sspai"],
        }),
        "weibo" => Ok(HotSourceMeta {
            id: "weibo",
            name: "微博热搜",
            daily_hot_routes: &["weibo"],
        }),
        "zhihu" => Ok(HotSourceMeta {
            id: "zhihu",
            name: "知乎热榜",
            daily_hot_routes: &["zhihu"],
        }),
        _ => Err(AppError::BadRequest(
            "不支持的热榜源，支持: github, hackernews, v2ex, bilibili, juejin, sspai, weibo, zhihu"
                .to_string(),
        )),
    }
}

async fn get_cached_hot_list(state: &AppState, cache_key: &str) -> Option<HotListResponse> {
    if let Some(val) = state.mem_cache_get(cache_key).await {
        if let Ok(resp) = serde_json::from_value::<HotListResponse>(val) {
            return Some(resp);
        }
    }
    if let Some((raw, remaining_ttl)) = db::cache_get_with_ttl(&state.db, cache_key).await {
        if let Ok(resp) = serde_json::from_str::<HotListResponse>(&raw) {
            if let Ok(val) = serde_json::to_value(&resp) {
                let mem_ttl = (remaining_ttl.min(MAX_MEMORY_CACHE_TTL_SECS as u64) as i64).max(1);
                state
                    .mem_cache_set(cache_key.to_string(), val, mem_ttl)
                    .await;
            }
            return Some(resp);
        }
    }
    None
}

pub(crate) async fn get_hot_list(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<HotListQuery>,
) -> AppResult<Json<ApiResponse<HotListResponse>>> {
    let client_ip = extract_client_ip(
        &req_headers,
        conn.map(|Extension(ConnectInfo(a))| a),
        &state.config,
    );
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    if !state
        .check_rate_limit(
            format!("widget_hot:{rate_ip}"),
            Duration::from_secs(60),
            HOT_RATE_LIMIT_PER_MIN,
        )
        .await
    {
        tracing::warn!(
            event = "widgets.hot.rate_limited",
            client_ip = %client_ip,
            "Hotlist widget query rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "热榜请求过于频繁，请稍后再试".to_string(),
        ));
    }

    if params.refresh.unwrap_or(false) {
        let refresh_subject = match maybe_user.as_ref() {
            Some(u) => format!("user:{}", u.user_id),
            None => format!("ip:{rate_ip}"),
        };
        if !state
            .check_rate_limit(
                format!("widget_refresh:hot:{refresh_subject}"),
                Duration::from_secs(60),
                HOT_FORCE_REFRESH_RATE_LIMIT_PER_MIN,
            )
            .await
        {
            tracing::warn!(
                event = "widgets.hot.force_refresh_rate_limited",
                subject = %refresh_subject,
                "Hotlist force refresh rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "热榜强制刷新过于频繁，请稍后再试".to_string(),
            ));
        }
    }

    let meta = resolve_hot_source(params.source.as_deref())?;
    let force_refresh = params.refresh.unwrap_or(false) && maybe_user.is_some();
    let cache_key = format!("hot:v1:{}", meta.id);

    if !force_refresh {
        if let Some(cached) = get_cached_hot_list(&state, &cache_key).await {
            return Ok(ApiResponse::ok(cached));
        }
    }

    // Singleflight coalescing: prevent concurrent thundering-herd upstream scrapes when hotlist cache expires
    let flight_lock = state.acquire_singleflight(&cache_key);
    let _flight_guard = flight_lock.lock().await;

    if !force_refresh {
        if let Some(cached) = get_cached_hot_list(&state, &cache_key).await {
            return Ok(ApiResponse::ok(cached));
        }
    }

    // Track 1: Optional configured `state.config.daily_hot_api_url` (e.g. http://localhost:6688)
    let mut fetched_items: Option<Vec<HotListItem>> = None;
    let configured_daily_hot = state
        .config
        .daily_hot_api_url
        .as_deref()
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty());

    if let Some(base_url) = configured_daily_hot {
        fetched_items = fetch_from_daily_hot_api(&state, base_url, meta).await;
    }

    // Track 2: Native Rust direct upstream fetchers (fallback or primary when DAILY_HOT_API_URL is unset)
    if fetched_items.as_ref().is_none_or(|list| list.is_empty()) {
        fetched_items = fetch_native_hot_items(&state.http_client, meta.id).await;
    }

    if let Some(mut items) = fetched_items.filter(|list| !list.is_empty()) {
        items.truncate(HOT_MAX_ITEMS);
        let resp = HotListResponse {
            source: meta.id.to_string(),
            source_name: meta.name.to_string(),
            updated_at: Utc::now().to_rfc3339(),
            items,
        };
        if let Ok(raw) = serde_json::to_string(&resp) {
            let _ = db::cache_set(&state.db, &cache_key, &raw, HOT_DB_CACHE_TTL_SECS).await;
        }
        if let Ok(val) = serde_json::to_value(&resp) {
            state
                .mem_cache_set(cache_key, val, HOT_MEM_CACHE_TTL_SECS)
                .await;
        }
        return Ok(ApiResponse::ok(resp));
    }

    // Stale-if-error fallback: return expired SQLite cache entry if external upstream is offline or rate-limited
    if let Some(stale_raw) = db::cache_get_allow_stale(&state.db, &cache_key).await {
        if let Ok(stale_resp) = serde_json::from_str::<HotListResponse>(&stale_raw) {
            return Ok(ApiResponse::ok(stale_resp));
        }
    }

    // Cold-cache offline fallback: never panic or return 500
    Ok(ApiResponse::ok(HotListResponse {
        source: meta.id.to_string(),
        source_name: meta.name.to_string(),
        updated_at: Utc::now().to_rfc3339(),
        items: Vec::new(),
    }))
}

async fn fetch_from_daily_hot_api(
    state: &Arc<AppState>,
    base_url: &str,
    meta: HotSourceMeta,
) -> Option<Vec<HotListItem>> {
    let parsed_base = url::Url::parse(base_url).ok()?;
    net_guard::validate_admin_configured_service_url(&parsed_base, true).ok()?;

    let client = if net_guard::is_loopback_url_target(&parsed_base) {
        &state.daily_hot_http_client
    } else {
        &state.http_client
    };

    let base_clean = base_url.trim_end_matches('/');
    for route in meta.daily_hot_routes {
        let target_url = format!("{base_clean}/{route}");
        let Ok(resp) = client
            .get(&target_url)
            .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
            .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        if let Ok(body) =
            net_guard::read_json_capped::<Value>(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await
        {
            let items = parse_daily_hot_api_payload(&body);
            if !items.is_empty() {
                return Some(items);
            }
        }
    }
    None
}

pub fn parse_daily_hot_api_payload(body: &Value) -> Vec<HotListItem> {
    let arr = body
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| body.get("items").and_then(|v| v.as_array()));
    let Some(arr) = arr else {
        return Vec::new();
    };

    let mut items = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, row) in arr.iter().enumerate() {
        let Some(title) = row
            .get("title")
            .and_then(value_to_clean_string)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(url) = row
            .get("url")
            .and_then(value_to_clean_string)
            .or_else(|| row.get("mobileUrl").and_then(value_to_clean_string))
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        else {
            continue;
        };
        let id = row
            .get("id")
            .and_then(value_to_clean_string)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("hot-{}", idx + 1));
        let hot = row.get("hot").and_then(format_hot_value);
        let desc = row
            .get("desc")
            .and_then(value_to_clean_string)
            .or_else(|| row.get("author").and_then(value_to_clean_string))
            .map(|d| truncate_clean_text(&d, 140))
            .filter(|s| !s.is_empty());

        items.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
        if items.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    items
}

async fn fetch_native_hot_items(
    client: &reqwest::Client,
    source: &str,
) -> Option<Vec<HotListItem>> {
    match source {
        "github" => {
            let since = (Utc::now() - ChronoDuration::days(7))
                .format("%Y-%m-%d")
                .to_string();
            let url = format!(
                "https://api.github.com/search/repositories?q=created:>{since}&sort=stars&order=desc&per_page=30"
            );
            let resp = client
                .get(&url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header(reqwest::header::USER_AGENT, "WebDesk-HotList/0.1")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_github_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "hackernews" => {
            let url = "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_hackernews_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "v2ex" => {
            let url = "https://www.v2ex.com/api/topics/hot.json";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_v2ex_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "bilibili" => {
            for url in [
                "https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
                "https://api.bilibili.com/x/web-interface/popular?ps=30&pn=1",
            ] {
                if let Ok(resp) = client
                    .get(url)
                    .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                    .header(reqwest::header::REFERER, "https://www.bilibili.com/")
                    .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = net_guard::read_json_capped::<Value>(
                            resp,
                            net_guard::DEFAULT_UPSTREAM_MAX_BYTES,
                        )
                        .await
                        {
                            let items = parse_bilibili_hot(&body);
                            if !items.is_empty() {
                                return Some(items);
                            }
                        }
                    }
                }
            }
            None
        }
        "juejin" => {
            let url = "https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&spider=0";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://juejin.cn/")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_juejin_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "sspai" => {
            let url = "https://sspai.com/api/v1/article/tag/page/get?limit=30&offset=0&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0&released=false";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://sspai.com/")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_sspai_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "weibo" => {
            let url = "https://weibo.com/ajax/side/hotSearch";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://weibo.com/")
                .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_weibo_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "zhihu" => {
            for url in [
                "https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=30&desktop=true",
                "https://api.zhihu.com/topstory/hot-list?limit=30",
            ] {
                if let Ok(resp) = client
                    .get(url)
                    .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                    .header(reqwest::header::REFERER, "https://www.zhihu.com/hot")
                    .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = net_guard::read_json_capped::<Value>(
                            resp,
                            net_guard::DEFAULT_UPSTREAM_MAX_BYTES,
                        )
                        .await
                        {
                            let items = parse_zhihu_hot(&body);
                            if !items.is_empty() {
                                return Some(items);
                            }
                        }
                    }
                }
            }
            None
        }
        _ => None,
    }
}

pub fn parse_github_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for repo in arr.iter().take(HOT_MAX_ITEMS) {
        let Some(title) = repo.get("full_name").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(url) = repo.get("html_url").and_then(value_to_clean_string) else {
            continue;
        };
        let id = repo
            .get("id")
            .and_then(value_to_clean_string)
            .unwrap_or_else(|| title.clone());
        let stars = repo
            .get("stargazers_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let lang = repo.get("language").and_then(value_to_clean_string);
        let hot = match lang {
            Some(l) if !l.is_empty() => Some(format!("★ {} · {l}", format_compact_count(stars))),
            _ => Some(format!("★ {}", format_compact_count(stars))),
        };
        let desc = repo
            .get("description")
            .and_then(value_to_clean_string)
            .map(|d| truncate_clean_text(&d, 140))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_hackernews_hot(body: &Value) -> Vec<HotListItem> {
    let Some(hits) = body.get("hits").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(hits.len().min(HOT_MAX_ITEMS));
    for hit in hits.iter().take(HOT_MAX_ITEMS) {
        let Some(id) = hit.get("objectID").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = hit.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = hit
            .get("url")
            .and_then(value_to_clean_string)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={id}"));
        let points = hit.get("points").and_then(|v| v.as_u64()).unwrap_or(0);
        let comments = hit
            .get("num_comments")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let author = hit.get("author").and_then(value_to_clean_string);
        let hot = Some(format!("{points} pts"));
        let desc = match author {
            Some(a) if !a.is_empty() => Some(format!("{comments} comments · by {a}")),
            _ => Some(format!("{comments} comments")),
        };

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_v2ex_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr.iter().take(HOT_MAX_ITEMS) {
        let Some(id) = item.get("id").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = item
            .get("url")
            .and_then(value_to_clean_string)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .unwrap_or_else(|| format!("https://www.v2ex.com/t/{id}"));
        let replies = item.get("replies").and_then(|v| v.as_u64()).unwrap_or(0);
        let hot = Some(format!("{replies} 回复"));
        let node_title = item
            .get("node")
            .and_then(|n| n.get("title"))
            .and_then(value_to_clean_string);
        let content_snippet = item
            .get("content")
            .and_then(value_to_clean_string)
            .map(|c| truncate_clean_text(&c, 100))
            .filter(|s| !s.is_empty());
        let desc = match (node_title, content_snippet) {
            (Some(n), Some(c)) => Some(format!("{n} · {c}")),
            (Some(n), None) => Some(n),
            (None, Some(c)) => Some(c),
            (None, None) => None,
        };

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_bilibili_hot(body: &Value) -> Vec<HotListItem> {
    let Some(list) = body
        .get("data")
        .and_then(|d| d.get("list"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(list.len().min(HOT_MAX_ITEMS));
    for item in list.iter().take(HOT_MAX_ITEMS) {
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let bvid = item.get("bvid").and_then(value_to_clean_string);
        let aid = item.get("aid").and_then(value_to_clean_string);
        let id = bvid
            .clone()
            .or(aid.clone())
            .unwrap_or_else(|| title.clone());
        let url = item
            .get("short_link_v2")
            .and_then(value_to_clean_string)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .or_else(|| bvid.map(|bv| format!("https://www.bilibili.com/video/{bv}")))
            .or_else(|| aid.map(|av| format!("https://www.bilibili.com/video/av{av}")))
            .unwrap_or_else(|| "https://www.bilibili.com/v/popular/rank/all".to_string());
        let views = item
            .get("stat")
            .and_then(|s| s.get("view"))
            .and_then(|v| v.as_u64());
        let hot = views.map(|v| format!("{}播放", format_compact_cn_count(v)));
        let owner = item
            .get("owner")
            .and_then(|o| o.get("name"))
            .and_then(value_to_clean_string);
        let raw_desc = item
            .get("desc")
            .and_then(value_to_clean_string)
            .filter(|d| d != "-" && !d.is_empty())
            .map(|d| truncate_clean_text(&d, 100));
        let desc = match (owner, raw_desc) {
            (Some(up), Some(d)) => Some(format!("UP: {up} · {d}")),
            (Some(up), None) => Some(format!("UP: {up}")),
            (None, d) => d,
        };

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_juejin_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for row in arr.iter().take(HOT_MAX_ITEMS) {
        let content = row.get("content").unwrap_or(row);
        let Some(id) = content
            .get("content_id")
            .and_then(value_to_clean_string)
            .or_else(|| content.get("article_id").and_then(value_to_clean_string))
        else {
            continue;
        };
        let Some(title) = content.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = format!("https://juejin.cn/post/{id}");
        let hot_num = row
            .get("content_counter")
            .and_then(|c| c.get("hot_rank").or_else(|| c.get("view")))
            .and_then(|v| v.as_u64());
        let hot = hot_num.map(|n| format!("{} 热度", format_compact_cn_count(n)));
        let author = row
            .get("author")
            .and_then(|a| a.get("name"))
            .and_then(value_to_clean_string);
        let brief = content
            .get("brief")
            .and_then(value_to_clean_string)
            .map(|b| truncate_clean_text(&b, 120))
            .filter(|s| !s.is_empty());
        let desc = brief.or(author);

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_sspai_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr.iter().take(HOT_MAX_ITEMS) {
        let Some(id) = item.get("id").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = format!("https://sspai.com/post/{id}");
        let likes = item.get("like_count").and_then(|v| v.as_u64());
        let hot = likes.map(|l| format!("{l} 赞"));
        let desc = item
            .get("summary")
            .and_then(value_to_clean_string)
            .map(|s| truncate_clean_text(&s, 120))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_weibo_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body
        .get("data")
        .and_then(|d| d.get("realtime"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, item) in arr.iter().enumerate() {
        // Skip commercial/ad entries when marked
        if item.get("is_ad").and_then(|v| v.as_i64()) == Some(1) {
            continue;
        }
        let Some(word) = item
            .get("note")
            .and_then(value_to_clean_string)
            .or_else(|| item.get("word").and_then(value_to_clean_string))
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let query_word = item
            .get("word")
            .and_then(value_to_clean_string)
            .unwrap_or_else(|| word.clone());
        let url = format!(
            "https://s.weibo.com/weibo?q=%23{}%23",
            encode_uri_component(&query_word)
        );
        let id = item
            .get("mid")
            .and_then(value_to_clean_string)
            .unwrap_or_else(|| format!("weibo-{}", idx + 1));
        let hot = item
            .get("num")
            .or_else(|| item.get("raw_hot"))
            .and_then(|v| v.as_u64())
            .map(format_compact_cn_count);
        let desc = item
            .get("label_name")
            .and_then(value_to_clean_string)
            .or_else(|| item.get("category").and_then(value_to_clean_string))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title: word,
            url,
            hot,
            desc,
        });
        if out.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    out
}

pub fn parse_zhihu_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, item) in arr.iter().enumerate().take(HOT_MAX_ITEMS) {
        let target = item.get("target").unwrap_or(item);
        let Some(title) = target.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let qid = target.get("id").and_then(value_to_clean_string);
        let id = qid
            .clone()
            .or_else(|| item.get("id").and_then(value_to_clean_string))
            .unwrap_or_else(|| format!("zhihu-{}", idx + 1));
        let url = match qid {
            Some(ref q) if q.chars().all(|c| c.is_ascii_digit()) => {
                format!("https://www.zhihu.com/question/{q}")
            }
            _ => target
                .get("url")
                .and_then(value_to_clean_string)
                .map(|u| {
                    u.replace(
                        "https://api.zhihu.com/questions/",
                        "https://www.zhihu.com/question/",
                    )
                    .replace(
                        "http://api.zhihu.com/questions/",
                        "https://www.zhihu.com/question/",
                    )
                })
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                .unwrap_or_else(|| "https://www.zhihu.com/hot".to_string()),
        };
        let hot = item
            .get("detail_text")
            .and_then(value_to_clean_string)
            .filter(|s| !s.is_empty());
        let desc = target
            .get("excerpt")
            .and_then(value_to_clean_string)
            .map(|e| truncate_clean_text(&e, 140))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

fn value_to_clean_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn format_hot_value(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                Some(format_compact_cn_count(u))
            } else {
                Some(n.to_string())
            }
        }
        _ => None,
    }
}

fn format_compact_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn format_compact_cn_count(n: u64) -> String {
    if n >= 100_000_000 {
        format!("{:.1}亿", n as f64 / 100_000_000.0)
    } else if n >= 10_000 {
        format!("{:.1}万", n as f64 / 10_000.0)
    } else {
        n.to_string()
    }
}

fn truncate_clean_text(s: &str, max_chars: usize) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_sources_and_payload_parsers_normalize_all_8_platforms() {
        for valid in [
            "github",
            "hackernews",
            "v2ex",
            "bilibili",
            "juejin",
            "sspai",
            "weibo",
            "zhihu",
        ] {
            let meta = resolve_hot_source(Some(valid)).expect("valid hot source");
            assert_eq!(meta.id, valid);
            assert!(!meta.name.is_empty());
        }
        assert!(resolve_hot_source(None).is_ok());
        assert!(resolve_hot_source(Some("invalid_source")).is_err());

        let daily_hot_sample = serde_json::json!({
            "code": 200,
            "data": [{
                "id": 101,
                "title": "Rust 2026 生态报告",
                "url": "https://example.com/rust-2026",
                "hot": 125000,
                "desc": "高性能后端实践"
            }]
        });
        let parsed_dh = parse_daily_hot_api_payload(&daily_hot_sample);
        assert_eq!(parsed_dh.len(), 1);
        assert_eq!(parsed_dh[0].id, "101");
        assert_eq!(parsed_dh[0].title, "Rust 2026 生态报告");
        assert_eq!(parsed_dh[0].hot.as_deref(), Some("12.5万"));

        let gh_sample = serde_json::json!({
            "items": [{
                "id": 42,
                "full_name": "tokio-rs/axum",
                "html_url": "https://github.com/tokio-rs/axum",
                "stargazers_count": 21500,
                "language": "Rust",
                "description": "Web framework"
            }]
        });
        let gh = parse_github_hot(&gh_sample);
        assert_eq!(gh.len(), 1);
        assert_eq!(gh[0].title, "tokio-rs/axum");
        assert_eq!(gh[0].hot.as_deref(), Some("★ 21.5k · Rust"));

        let hn_sample = serde_json::json!({
            "hits": [{
                "objectID": "999",
                "title": "Show HN: WebDesk",
                "points": 320,
                "num_comments": 85,
                "author": "alice"
            }]
        });
        let hn = parse_hackernews_hot(&hn_sample);
        assert_eq!(hn.len(), 1);
        assert_eq!(hn[0].url, "https://news.ycombinator.com/item?id=999");
        assert_eq!(hn[0].hot.as_deref(), Some("320 pts"));
    }
}
