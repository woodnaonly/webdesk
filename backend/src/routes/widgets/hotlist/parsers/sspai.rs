use std::time::Duration;

use serde_json::Value;

use crate::{net_guard, utils::encode_uri_component};

use super::{
    truncate_clean_text, value_to_clean_string, HotListItem, HOT_BROWSER_UA, HOT_MAX_ITEMS,
    HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_sspai_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    let url = "https://sspai.com/api/v1/article/tag/page/get?limit=30&offset=0&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0&released=false";
    let resp = match client
        .get(url)
        .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
        .header(reqwest::header::REFERER, "https://sspai.com/")
        .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::debug!(source = "sspai", error = %err, "Hotlist upstream request failed");
            return None;
        }
    };
    if !resp.status().is_success() {
        tracing::debug!(source = "sspai", status = %resp.status(), "Hotlist upstream returned non-success status");
        return None;
    }
    let body: Value =
        match net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await {
            Ok(b) => b,
            Err(err) => {
                tracing::debug!(source = "sspai", error = %err, "Hotlist JSON parse failed");
                return None;
            }
        };
    let items = parse_sspai_hot(&body);
    if items.is_empty() {
        tracing::debug!(
            source = "sspai",
            "Hotlist payload contained zero valid items"
        );
        None
    } else {
        Some(items)
    }
}

pub fn parse_sspai_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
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
        let url = format!("https://sspai.com/post/{}", encode_uri_component(&id));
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
    fn parse_sspai_hot_formats_likes_and_summary() {
        let payload = json!({
            "data": [
                {
                    "id": 88421,
                    "title": "高效能桌面整理指南",
                    "like_count": 315,
                    "summary": "  打造极简数字工作台  "
                },
                {
                    "id": 88422,
                    "title": "无摘要文章"
                }
            ]
        });
        let items = parse_sspai_hot(&payload);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].url, "https://sspai.com/post/88421");
        assert_eq!(items[0].hot.as_deref(), Some("315 赞"));
        assert_eq!(items[0].desc.as_deref(), Some("打造极简数字工作台"));
        assert_eq!(items[1].hot, None);
        assert_eq!(items[1].desc, None);
    }
}
