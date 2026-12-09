use std::{sync::Arc, time::Duration};

use serde_json::Value;

use crate::{models::AppState, net_guard};

use super::{HotListItem, HotSourceMeta, HOT_MAX_ITEMS};

mod bilibili;
mod github;
mod hackernews;
mod juejin;
mod sspai;
mod v2ex;
mod weibo;
mod zhihu;

pub use bilibili::parse_bilibili_hot;
pub use github::parse_github_hot;
pub use hackernews::parse_hackernews_hot;
pub use juejin::parse_juejin_hot;
pub use sspai::parse_sspai_hot;
pub use v2ex::parse_v2ex_hot;
pub use weibo::parse_weibo_hot;
pub use zhihu::parse_zhihu_hot;

pub(super) const HOT_TIMEOUT_SECS: u64 = 6;
pub(super) const HOT_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub(super) fn is_safe_http_url(u: &str) -> bool {
    let trimmed = u.trim();
    if trimmed.is_empty()
        || trimmed.len() > crate::models::MAX_URL_LENGTH
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }
    match url::Url::parse(trimmed) {
        Ok(parsed) => {
            matches!(parsed.scheme(), "http" | "https")
                && parsed.host_str().is_some_and(|h| !h.is_empty())
        }
        Err(_) => false,
    }
}

pub(super) fn is_safe_alnum_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 128
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub(crate) async fn fetch_from_daily_hot_api(
    state: &Arc<AppState>,
    base_url: &str,
    meta: HotSourceMeta,
) -> Option<Vec<HotListItem>> {
    let breaker_key = format!("hotlist:daily_hot:{}", meta.id);
    if state.upstream_breaker.is_open(&breaker_key) {
        tracing::debug!(source = meta.id, "DailyHotApi circuit breaker is open");
        return None;
    }

    let parsed_base = match url::Url::parse(base_url) {
        Ok(u) => u,
        Err(err) => {
            tracing::debug!(source = meta.id, error = %err, "Failed to parse DAILY_HOT_API_URL");
            return None;
        }
    };
    if let Err(err) = net_guard::validate_admin_configured_service_url(&parsed_base, true) {
        tracing::debug!(source = meta.id, error = %err, "DAILY_HOT_API_URL rejected by net_guard");
        return None;
    }

    let client = &state.daily_hot_http_client;

    let base_clean = base_url.trim_end_matches('/');
    for route in meta.daily_hot_routes {
        let target_url = format!("{base_clean}/{route}");
        let resp = match client
            .get(&target_url)
            .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
            .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::debug!(source = meta.id, route, error = %err, "DailyHotApi HTTP request failed");
                continue;
            }
        };
        if !resp.status().is_success() {
            tracing::debug!(
                source = meta.id,
                route,
                status = %resp.status(),
                "DailyHotApi returned non-success status"
            );
            continue;
        }
        match net_guard::read_json_capped::<Value>(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
            .await
        {
            Ok(body) => {
                let items = parse_daily_hot_api_payload(&body);
                if !items.is_empty() {
                    state.upstream_breaker.record_success(&breaker_key);
                    return Some(items);
                }
                tracing::debug!(
                    source = meta.id,
                    route,
                    "DailyHotApi payload contained zero valid items"
                );
            }
            Err(err) => {
                tracing::debug!(source = meta.id, route, error = %err, "DailyHotApi JSON parse failed");
            }
        }
    }
    state.upstream_breaker.record_default_failure(&breaker_key);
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
            .filter(|u| is_safe_http_url(u))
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

pub(crate) async fn fetch_native_hot_items(
    state: &AppState,
    source: &str,
) -> Option<Vec<HotListItem>> {
    let breaker_key = format!("hotlist:native:{source}");
    if state.upstream_breaker.is_open(&breaker_key) {
        return None;
    }

    let result = fetch_native_hot_items_uncached(&state.http_client, source).await;
    if result.as_ref().is_some_and(|items| !items.is_empty()) {
        state.upstream_breaker.record_success(&breaker_key);
    } else {
        state.upstream_breaker.record_default_failure(&breaker_key);
    }
    result
}

async fn fetch_native_hot_items_uncached(
    client: &reqwest::Client,
    source: &str,
) -> Option<Vec<HotListItem>> {
    match source {
        "github" => github::fetch_github_hot(client).await,
        "hackernews" => hackernews::fetch_hackernews_hot(client).await,
        "v2ex" => v2ex::fetch_v2ex_hot(client).await,
        "bilibili" => bilibili::fetch_bilibili_hot(client).await,
        "juejin" => juejin::fetch_juejin_hot(client).await,
        "sspai" => sspai::fetch_sspai_hot(client).await,
        "weibo" => weibo::fetch_weibo_hot(client).await,
        "zhihu" => zhihu::fetch_zhihu_hot(client).await,
        _ => None,
    }
}

pub(super) fn value_to_clean_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub(super) fn format_hot_value(v: &Value) -> Option<String> {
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

pub(super) fn format_compact_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

pub(super) fn format_compact_cn_count(n: u64) -> String {
    if n >= 100_000_000 {
        format!("{:.1}亿", n as f64 / 100_000_000.0)
    } else if n >= 10_000 {
        format!("{:.1}万", n as f64 / 10_000.0)
    } else {
        n.to_string()
    }
}

pub(super) fn truncate_clean_text(s: &str, max_chars: usize) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}
