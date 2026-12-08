use std::{sync::Arc, time::Duration};

use axum::{extract::State, Json};
use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppQuery, AppResult},
    infra::{tiered_cache::CacheLookupOptions, TieredCache},
    middleware::{auth::OptionalAuthUser, ClientIp},
    models::{ApiResponse, AppState},
};

mod parsers;

pub use parsers::{
    parse_bilibili_hot, parse_daily_hot_api_payload, parse_github_hot, parse_hackernews_hot,
    parse_juejin_hot, parse_sspai_hot, parse_v2ex_hot, parse_weibo_hot, parse_zhihu_hot,
};
use parsers::{fetch_from_daily_hot_api, fetch_native_hot_items};

const HOT_MEM_CACHE_TTL_SECS: i64 = 15 * 60;
const HOT_DB_CACHE_TTL_SECS: i64 = 30 * 60;
pub(crate) const HOT_MAX_ITEMS: usize = 30;
const HOT_RATE_LIMIT_PER_MIN: usize = 60;
const HOT_FORCE_REFRESH_RATE_LIMIT_PER_MIN: usize = 8;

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

pub(crate) async fn get_hot_list(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<HotListQuery>,
) -> AppResult<Json<ApiResponse<HotListResponse>>> {
    if !state.widget_rate_limiter.check_and_record(
        &format!("widget_hot:{}", client_ip.rate_key),
        Duration::from_secs(60),
        HOT_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "widgets.hot.rate_limited",
            client_ip = %client_ip.raw,
            "Hotlist widget query rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "热榜请求过于频繁，请稍后再试".to_string(),
        ));
    }

    if params.refresh.unwrap_or(false) {
        let refresh_subject = match maybe_user.as_ref() {
            Some(u) => format!("user:{}", u.user_id),
            None => format!("ip:{}", client_ip.rate_key),
        };
        if !state.widget_rate_limiter.check_and_record(
            &format!("widget_refresh:hot:{refresh_subject}"),
            Duration::from_secs(60),
            HOT_FORCE_REFRESH_RATE_LIMIT_PER_MIN,
        ) {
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

    let tiered = TieredCache::new(&state);
    let response = tiered
        .get_or_load_with(
            &cache_key,
            CacheLookupOptions {
                force_refresh,
                stale_if_error: true,
            },
            || async {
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

                let mut items = fetched_items.filter(|list| !list.is_empty())?;
                items.truncate(HOT_MAX_ITEMS);
                let resp = HotListResponse {
                    source: meta.id.to_string(),
                    source_name: meta.name.to_string(),
                    updated_at: Utc::now().to_rfc3339(),
                    items,
                };
                Some((resp, HOT_DB_CACHE_TTL_SECS, HOT_MEM_CACHE_TTL_SECS))
            },
        )
        .await
        .unwrap_or_else(|| HotListResponse {
            // Cold-cache offline fallback: never panic or return 500
            source: meta.id.to_string(),
            source_name: meta.name.to_string(),
            updated_at: Utc::now().to_rfc3339(),
            items: Vec::new(),
        });

    Ok(ApiResponse::ok(response))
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
