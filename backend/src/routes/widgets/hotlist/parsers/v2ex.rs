use std::time::Duration;

use serde_json::Value;

use crate::{net_guard, utils::encode_uri_component};

use super::{
    is_safe_http_url, truncate_clean_text, value_to_clean_string, HotListItem, HOT_BROWSER_UA,
    HOT_MAX_ITEMS, HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_v2ex_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    let url = "https://www.v2ex.com/api/topics/hot.json";
    let resp = match client
        .get(url)
        .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
        .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::debug!(source = "v2ex", error = %err, "Hotlist upstream request failed");
            return None;
        }
    };
    if !resp.status().is_success() {
        tracing::debug!(source = "v2ex", status = %resp.status(), "Hotlist upstream returned non-success status");
        return None;
    }
    let body: Value =
        match net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await {
            Ok(b) => b,
            Err(err) => {
                tracing::debug!(source = "v2ex", error = %err, "Hotlist JSON parse failed");
                return None;
            }
        };
    let items = parse_v2ex_hot(&body);
    if items.is_empty() {
        tracing::debug!(
            source = "v2ex",
            "Hotlist payload contained zero valid items"
        );
        None
    } else {
        Some(items)
    }
}

pub fn parse_v2ex_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr {
        let Some(id) = item.get("id").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = item
            .get("url")
            .and_then(value_to_clean_string)
            .filter(|u| is_safe_http_url(u))
            .unwrap_or_else(|| format!("https://www.v2ex.com/t/{}", encode_uri_component(&id)));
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
        if out.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parse_v2ex_hot_handles_normal_and_missing_url_items() {
        let payload = json!([
            {
                "id": 1001,
                "title": "Rust 异步运行时选型讨论",
                "url": "https://www.v2ex.com/t/1001",
                "replies": 88,
                "node": { "title": "程序员" },
                "content": "  Tokio   vs   smol   性能对比  "
            },
            {
                "id": 1002,
                "title": "无显式 URL 回退测试",
                "url": "javascript:alert(1)",
                "replies": 12
            },
            {
                "id": 1003,
                "title": "   "
            }
        ]);
        let items = parse_v2ex_hot(&payload);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "1001");
        assert_eq!(items[0].url, "https://www.v2ex.com/t/1001");
        assert_eq!(items[0].hot.as_deref(), Some("88 回复"));
        assert_eq!(
            items[0].desc.as_deref(),
            Some("程序员 · Tokio vs smol 性能对比")
        );
        assert_eq!(items[1].url, "https://www.v2ex.com/t/1002");
        assert_eq!(items[1].hot.as_deref(), Some("12 回复"));
        assert!(parse_v2ex_hot(&json!({})).is_empty());
    }
}
