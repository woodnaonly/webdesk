use std::{sync::Arc, time::Duration};

use chrono::{Duration as ChronoDuration, Utc};
use serde_json::Value;

use crate::{models::AppState, net_guard, utils::encode_uri_component};

use super::{HotListItem, HotSourceMeta, HOT_MAX_ITEMS};

const HOT_TIMEOUT_SECS: u64 = 6;
const HOT_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DAILY_HOT_UPSTREAM_SERVICE: &str = "hotlist:daily_hot";

fn is_safe_http_url(u: &str) -> bool {
    u.starts_with("http://") || u.starts_with("https://")
}

fn is_safe_alnum_id(raw: &str) -> bool {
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
    if state.upstream_breaker.is_open(DAILY_HOT_UPSTREAM_SERVICE) {
        return None;
    }

    let parsed_base = url::Url::parse(base_url).ok()?;
    net_guard::validate_admin_configured_service_url(&parsed_base, true).ok()?;

    let client = &state.daily_hot_http_client;

    let base_clean = base_url.trim_end_matches('/');
    for route in meta.daily_hot_routes {
        let target_url = format!("{base_clean}/{route}");
        let Ok(resp) = client
            .get(&target_url)
            .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
            .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        if let Ok(body) =
            net_guard::read_json_capped::<Value>(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES).await
        {
            let items = parse_daily_hot_api_payload(&body);
            if !items.is_empty() {
                state
                    .upstream_breaker
                    .record_success(DAILY_HOT_UPSTREAM_SERVICE);
                return Some(items);
            }
        }
    }
    state
        .upstream_breaker
        .record_default_failure(DAILY_HOT_UPSTREAM_SERVICE);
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
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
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
        "github" => {
            let since = (Utc::now() - ChronoDuration::days(7))
                .format("%Y-%m-%d")
                .to_string();
            let url = format!(
                "https://api.github.com/search/repositories?q=created:>{since}&sort=stars&order=desc&per_page=30"
            );
            let resp = client
                .get(&url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header(reqwest::header::USER_AGENT, "WebDesk-HotList/0.1")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_github_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "hackernews" => {
            let url = "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_hackernews_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "v2ex" => {
            let url = "https://www.v2ex.com/api/topics/hot.json";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_v2ex_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "bilibili" => {
            for url in [
                "https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
                "https://api.bilibili.com/x/web-interface/popular?ps=30&pn=1",
            ] {
                if let Ok(resp) = client
                    .get(url)
                    .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                    .header(reqwest::header::REFERER, "https://www.bilibili.com/")
                    .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = net_guard::read_json_capped::<Value>(
                            resp,
                            net_guard::DEFAULT_UPSTREAM_MAX_BYTES,
                        )
                        .await
                        {
                            let items = parse_bilibili_hot(&body);
                            if !items.is_empty() {
                                return Some(items);
                            }
                        }
                    }
                }
            }
            None
        }
        "juejin" => {
            let url = "https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&spider=0";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://juejin.cn/")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_juejin_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "sspai" => {
            let url = "https://sspai.com/api/v1/article/tag/page/get?limit=30&offset=0&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0&released=false";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://sspai.com/")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_sspai_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "weibo" => {
            let url = "https://weibo.com/ajax/side/hotSearch";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://weibo.com/")
                .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value =
                net_guard::read_json_capped(resp, net_guard::DEFAULT_UPSTREAM_MAX_BYTES)
                    .await
                    .ok()?;
            let items = parse_weibo_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "zhihu" => {
            for url in [
                "https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=30&desktop=true",
                "https://api.zhihu.com/topstory/hot-list?limit=30",
            ] {
                if let Ok(resp) = client
                    .get(url)
                    .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                    .header(reqwest::header::REFERER, "https://www.zhihu.com/hot")
                    .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = net_guard::read_json_capped::<Value>(
                            resp,
                            net_guard::DEFAULT_UPSTREAM_MAX_BYTES,
                        )
                        .await
                        {
                            let items = parse_zhihu_hot(&body);
                            if !items.is_empty() {
                                return Some(items);
                            }
                        }
                    }
                }
            }
            None
        }
        _ => None,
    }
}

pub fn parse_github_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for repo in arr.iter().take(HOT_MAX_ITEMS) {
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
    }
    out
}

pub fn parse_hackernews_hot(body: &Value) -> Vec<HotListItem> {
    let Some(hits) = body.get("hits").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(hits.len().min(HOT_MAX_ITEMS));
    for hit in hits.iter().take(HOT_MAX_ITEMS) {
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
    }
    out
}

pub fn parse_v2ex_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr.iter().take(HOT_MAX_ITEMS) {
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
    }
    out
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
    for item in list.iter().take(HOT_MAX_ITEMS) {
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
    }
    out
}

pub fn parse_juejin_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for row in arr.iter().take(HOT_MAX_ITEMS) {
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
    }
    out
}

pub fn parse_sspai_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr.iter().take(HOT_MAX_ITEMS) {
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
    }
    out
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

pub fn parse_zhihu_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, item) in arr.iter().enumerate().take(HOT_MAX_ITEMS) {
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
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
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
    }
    out
}

fn value_to_clean_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn format_hot_value(v: &Value) -> Option<String> {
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

fn format_compact_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn format_compact_cn_count(n: u64) -> String {
    if n >= 100_000_000 {
        format!("{:.1}亿", n as f64 / 100_000_000.0)
    } else if n >= 10_000 {
        format!("{:.1}万", n as f64 / 10_000.0)
    } else {
        n.to_string()
    }
}

fn truncate_clean_text(s: &str, max_chars: usize) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
