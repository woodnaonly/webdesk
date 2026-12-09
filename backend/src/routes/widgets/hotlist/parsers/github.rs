use std::time::Duration;

use chrono::{Duration as ChronoDuration, Utc};
use serde_json::Value;

use crate::net_guard;

use super::{
    format_compact_count, is_safe_http_url, truncate_clean_text, value_to_clean_string,
    HotListItem, HOT_MAX_ITEMS, HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_github_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    let since = (Utc::now() - ChronoDuration::days(7))
        .format("%Y-%m-%d")
        .to_string();
    let url = format!(
        "https://api.github.com/search/repositories?q=created:>{since}&sort=stars&order=desc&per_page=30"
    );
    let resp = match client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header(reqwest::header::USER_AGENT, "WebDesk-HotList/2.0")
        .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::debug!(source = "github", error = %err, "Hotlist upstream request failed");
            return None;
        }
    };
    if !resp.status().is_success() {
        tracing::debug!(source = "github", status = %resp.status(), "Hotlist upstream returned non-success status");
        return None;
    }
    let body: Value =
        match net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await {
            Ok(b) => b,
            Err(err) => {
                tracing::debug!(source = "github", error = %err, "Hotlist JSON parse failed");
                return None;
            }
        };
    let items = parse_github_hot(&body);
    if items.is_empty() {
        tracing::debug!(
            source = "github",
            "Hotlist payload contained zero valid items"
        );
        None
    } else {
        Some(items)
    }
}

pub fn parse_github_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for repo in arr {
        let Some(title) = repo.get("full_name").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(url) = repo
            .get("html_url")
            .and_then(value_to_clean_string)
            .filter(|u| is_safe_http_url(u))
        else {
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
        if out.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    out
}
