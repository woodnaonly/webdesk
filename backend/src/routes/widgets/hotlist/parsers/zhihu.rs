use std::time::Duration;

use serde_json::Value;

use crate::net_guard;

use super::{
    is_safe_http_url, truncate_clean_text, value_to_clean_string, HotListItem, HOT_BROWSER_UA,
    HOT_MAX_ITEMS, HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_zhihu_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    for url in [
        "https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=30&desktop=true",
        "https://api.zhihu.com/topstory/hot-list?limit=30",
    ] {
        let resp = match client
            .get(url)
            .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
            .header(reqwest::header::REFERER, "https://www.zhihu.com/hot")
            .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::debug!(source = "zhihu", url, error = %err, "Hotlist upstream request failed");
                continue;
            }
        };
        if !resp.status().is_success() {
            tracing::debug!(source = "zhihu", url, status = %resp.status(), "Hotlist upstream returned non-success status");
            continue;
        }
        match net_guard::read_json_capped::<Value>(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
            .await
        {
            Ok(body) => {
                let items = parse_zhihu_hot(&body);
                if !items.is_empty() {
                    return Some(items);
                }
                tracing::debug!(
                    source = "zhihu",
                    url,
                    "Hotlist payload contained zero valid items"
                );
            }
            Err(err) => {
                tracing::debug!(source = "zhihu", url, error = %err, "Hotlist JSON parse failed");
            }
        }
    }
    None
}

pub fn parse_zhihu_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, item) in arr.iter().enumerate() {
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
                .filter(|u| is_safe_http_url(u))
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
    fn parse_zhihu_hot_normalizes_question_urls_and_detail_text() {
        let payload = json!({
            "data": [
                {
                    "id": "card-1",
                    "detail_text": "1280 万热度",
                    "target": {
                        "id": 654321,
                        "title": "如何评价 Rust 2026 的发展？",
                        "excerpt": "内存安全与高性能并存"
                    }
                },
                {
                    "id": "card-2",
                    "detail_text": "320 万热度",
                    "target": {
                        "id": "non-numeric-id",
                        "title": "API URL 重写测试",
                        "url": "https://api.zhihu.com/questions/998877"
                    }
                }
            ]
        });
        let items = parse_zhihu_hot(&payload);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "654321");
        assert_eq!(items[0].url, "https://www.zhihu.com/question/654321");
        assert_eq!(items[0].hot.as_deref(), Some("1280 万热度"));
        assert_eq!(items[0].desc.as_deref(), Some("内存安全与高性能并存"));
        assert_eq!(items[1].url, "https://www.zhihu.com/question/998877");
    }
}
