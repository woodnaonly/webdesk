use std::time::Duration;

use serde_json::Value;

use crate::{net_guard, utils::encode_uri_component};

use super::{
    is_safe_http_url, value_to_clean_string, HotListItem, HOT_BROWSER_UA, HOT_MAX_ITEMS,
    HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_hackernews_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    let url = "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30";
    let resp = match client
        .get(url)
        .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
        .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::debug!(source = "hackernews", error = %err, "Hotlist upstream request failed");
            return None;
        }
    };
    if !resp.status().is_success() {
        tracing::debug!(source = "hackernews", status = %resp.status(), "Hotlist upstream returned non-success status");
        return None;
    }
    let body: Value =
        match net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await {
            Ok(b) => b,
            Err(err) => {
                tracing::debug!(source = "hackernews", error = %err, "Hotlist JSON parse failed");
                return None;
            }
        };
    let items = parse_hackernews_hot(&body);
    if items.is_empty() {
        tracing::debug!(
            source = "hackernews",
            "Hotlist payload contained zero valid items"
        );
        None
    } else {
        Some(items)
    }
}

pub fn parse_hackernews_hot(body: &Value) -> Vec<HotListItem> {
    let Some(hits) = body.get("hits").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(hits.len().min(HOT_MAX_ITEMS));
    for hit in hits {
        let Some(id) = hit.get("objectID").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = hit.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = hit
            .get("url")
            .and_then(value_to_clean_string)
            .filter(|u| is_safe_http_url(u))
            .unwrap_or_else(|| {
                format!(
                    "https://news.ycombinator.com/item?id={}",
                    encode_uri_component(&id)
                )
            });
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
        if out.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    out
}
