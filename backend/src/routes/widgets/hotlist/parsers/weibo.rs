use std::time::Duration;

use serde_json::Value;

use crate::{net_guard, utils::encode_uri_component};

use super::{
    format_compact_cn_count, value_to_clean_string, HotListItem, HOT_BROWSER_UA, HOT_MAX_ITEMS,
    HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_weibo_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    let url = "https://weibo.com/ajax/side/hotSearch";
    let resp = match client
        .get(url)
        .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
        .header(reqwest::header::REFERER, "https://weibo.com/")
        .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
        .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::debug!(source = "weibo", error = %err, "Hotlist upstream request failed");
            return None;
        }
    };
    if !resp.status().is_success() {
        tracing::debug!(source = "weibo", status = %resp.status(), "Hotlist upstream returned non-success status");
        return None;
    }
    let body: Value =
        match net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await {
            Ok(b) => b,
            Err(err) => {
                tracing::debug!(source = "weibo", error = %err, "Hotlist JSON parse failed");
                return None;
            }
        };
    let items = parse_weibo_hot(&body);
    if items.is_empty() {
        tracing::debug!(
            source = "weibo",
            "Hotlist payload contained zero valid items"
        );
        None
    } else {
        Some(items)
    }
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn parse_weibo_hot_skips_ads_and_encodes_search_query() {
        let payload = json!({
            "data": {
                "realtime": [
                    {
                        "is_ad": 1,
                        "word": "商业广告词条",
                        "num": 999999
                    },
                    {
                        "mid": "5001",
                        "note": "空间站最新画面",
                        "word": "空间站 最新画面",
                        "num": 2_450_000,
                        "label_name": "沸"
                    }
                ]
            }
        });
        let items = parse_weibo_hot(&payload);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "5001");
        assert_eq!(items[0].title, "空间站最新画面");
        assert!(items[0].url.starts_with("https://s.weibo.com/weibo?q=%23"));
        assert!(items[0].url.contains("%20"));
        assert_eq!(items[0].hot.as_deref(), Some("245.0万"));
        assert_eq!(items[0].desc.as_deref(), Some("沸"));
    }
}
