use std::time::Duration;

use serde_json::Value;

use crate::{net_guard, utils::encode_uri_component};

use super::{
    format_compact_cn_count, truncate_clean_text, value_to_clean_string, HotListItem,
    HOT_BROWSER_UA, HOT_MAX_ITEMS, HOT_TIMEOUT_SECS,
};

pub(super) async fn fetch_juejin_hot(client: &reqwest::Client) -> Option<Vec<HotListItem>> {
    let url =
        "https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&spider=0";
    let resp = match client
        .get(url)
        .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
        .header(reqwest::header::REFERER, "https://juejin.cn/")
        .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            tracing::debug!(source = "juejin", error = %err, "Hotlist upstream request failed");
            return None;
        }
    };
    if !resp.status().is_success() {
        tracing::debug!(source = "juejin", status = %resp.status(), "Hotlist upstream returned non-success status");
        return None;
    }
    let body: Value =
        match net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await {
            Ok(b) => b,
            Err(err) => {
                tracing::debug!(source = "juejin", error = %err, "Hotlist JSON parse failed");
                return None;
            }
        };
    let items = parse_juejin_hot(&body);
    if items.is_empty() {
        tracing::debug!(
            source = "juejin",
            "Hotlist payload contained zero valid items"
        );
        None
    } else {
        Some(items)
    }
}

pub fn parse_juejin_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for row in arr {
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
        let url = format!("https://juejin.cn/post/{}", encode_uri_component(&id));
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
    fn parse_juejin_hot_extracts_nested_content_and_counter() {
        let payload = json!({
            "data": [
                {
                    "content": {
                        "content_id": "7300112233",
                        "title": "深入理解 Axum 中间件",
                        "brief": "完整剖析 Tower Layer 与 Service"
                    },
                    "content_counter": { "hot_rank": 45600 },
                    "author": { "name": "掘金作者" }
                },
                {
                    "article_id": "7300999999",
                    "title": "扁平结构回退文章",
                    "content_counter": { "view": 990 },
                    "author": { "name": "备用作者" }
                }
            ]
        });
        let items = parse_juejin_hot(&payload);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, "7300112233");
        assert_eq!(items[0].url, "https://juejin.cn/post/7300112233");
        assert_eq!(items[0].hot.as_deref(), Some("4.6万 热度"));
        assert_eq!(
            items[0].desc.as_deref(),
            Some("完整剖析 Tower Layer 与 Service")
        );
        assert_eq!(items[1].url, "https://juejin.cn/post/7300999999");
        assert_eq!(items[1].desc.as_deref(), Some("备用作者"));
    }
}
