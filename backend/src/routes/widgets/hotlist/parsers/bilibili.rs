use std::time::Duration;

use serde_json::Value;

use crate::net_guard;

use super::{
    format_compact_cn_count, is_safe_alnum_id, is_safe_http_url, truncate_clean_text,
    value_to_clean_string, HotListItem, HOT_BROWSER_UA, HOT_MAX_ITEMS, HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_bilibili_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    for url in [
        "https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
        "https://api.bilibili.com/x/web-interface/popular?ps=30&pn=1",
    ] {
        let resp = match client
            .get(url)
            .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
            .header(reqwest::header::REFERER, "https://www.bilibili.com/")
            .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                tracing::debug!(source = "bilibili", url, error = %err, "Hotlist upstream request failed");
                continue;
            }
        };
        if !resp.status().is_success() {
            tracing::debug!(source = "bilibili", url, status = %resp.status(), "Hotlist upstream returned non-success status");
            continue;
        }
        match net_guard::read_json_capped::<Value>(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
            .await
        {
            Ok(body) => {
                let items = parse_bilibili_hot(&body);
                if !items.is_empty() {
                    return Some(items);
                }
                tracing::debug!(
                    source = "bilibili",
                    url,
                    "Hotlist payload contained zero valid items"
                );
            }
            Err(err) => {
                tracing::debug!(source = "bilibili", url, error = %err, "Hotlist JSON parse failed");
            }
        }
    }
    None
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
    for item in list {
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
            .filter(|u| is_safe_http_url(u))
            .or_else(|| {
                bvid.filter(|bv| is_safe_alnum_id(bv))
                    .map(|bv| format!("https://www.bilibili.com/video/{bv}"))
            })
            .or_else(|| {
                aid.filter(|av| !av.is_empty() && av.bytes().all(|b| b.is_ascii_digit()))
                    .map(|av| format!("https://www.bilibili.com/video/av{av}"))
            })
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
    fn parse_bilibili_hot_formats_views_and_fallbacks() {
        let payload = json!({
            "data": {
                "list": [
                    {
                        "bvid": "BV1xx411c7mD",
                        "title": "硬核自制机械臂",
                        "short_link_v2": "https://b23.tv/abc123",
                        "stat": { "view": 1_520_000 },
                        "owner": { "name": "稚晖君" },
                        "desc": "从零设计开源机械臂"
                    },
                    {
                        "aid": 987654,
                        "title": "纯 AV 号视频",
                        "stat": { "view": 850 },
                        "owner": { "name": "UP主B" },
                        "desc": "-"
                    }
                ]
            }
        });
        let items = parse_bilibili_hot(&payload);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "BV1xx411c7mD");
        assert_eq!(items[0].url, "https://b23.tv/abc123");
        assert_eq!(items[0].hot.as_deref(), Some("152.0万播放"));
        assert_eq!(
            items[0].desc.as_deref(),
            Some("UP: 稚晖君 · 从零设计开源机械臂")
        );
        assert_eq!(items[1].id, "987654");
        assert_eq!(items[1].url, "https://www.bilibili.com/video/av987654");
        assert_eq!(items[1].hot.as_deref(), Some("850播放"));
        assert_eq!(items[1].desc.as_deref(), Some("UP: UP主B"));
    }
}
