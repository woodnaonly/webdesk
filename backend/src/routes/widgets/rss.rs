use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

use axum::{extract::State, Json};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::{
    db,
    error::{AppError, AppQuery, AppResult},
    infra::{tiered_cache::CacheLookupOptions, TieredCache},
    middleware::{auth::OptionalAuthUser, ClientIp},
    models::{ApiResponse, AppState},
    net_guard::{self, read_bytes_capped, validate_public_http_url},
    routes::directory::decode_html_entities,
};

const RSS_RATE_LIMIT_PER_MIN: usize = 30;
const RSS_FORCE_REFRESH_RATE_LIMIT_PER_MIN: usize = 8;
const RSS_CACHE_TTL_SECS: i64 = 10 * 60;
const RSS_MAX_BYTES: usize = 512 * 1024;
const RSS_TIMEOUT_SECS: u64 = 8;
const RSS_DEFAULT_LIMIT: usize = 15;
const RSS_MAX_LIMIT: usize = 30;
const MAX_RSS_URL_LEN: usize = 2048;
const RSS_MAX_FEED_TITLE_CHARS: usize = 100;
const RSS_MAX_ITEM_TITLE_CHARS: usize = 160;
const RSS_MAX_ITEM_DESC_CHARS: usize = 160;

#[derive(Debug, Deserialize)]
pub(crate) struct RssQuery {
    url: String,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    refresh: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RssFeedItem {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RssFeedResponse {
    pub feed_url: String,
    pub title: String,
    pub updated_at: String,
    pub items: Vec<RssFeedItem>,
}

/// Deterministic SHA-256 cache key for `/api/v1/widgets/rss`.
pub fn rss_cache_key(normalized_url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(normalized_url.as_bytes());
    format!("rss:v1:{:x}", hasher.finalize())
}

fn cdata_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?s)<!\[CDATA\[(.*?)\]\]>").expect("valid cdata regex"))
}

fn script_or_style_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)<(?:script|style)\b[^>]*>.*?</(?:script|style)>")
            .expect("valid script/style regex")
    })
}

fn html_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)</?[a-zA-Z!?][^>]*>").expect("valid html tag regex"))
}

fn rss_item_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<item(?:\s[^>]*)?>(.*?)</item>").expect("valid item regex"))
}

fn atom_entry_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)<entry(?:\s[^>]*)?>(.*?)</entry>").expect("valid entry regex")
    })
}

fn xml_link_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<link\b[^>]*>").expect("valid xml link tag regex"))
}

fn xml_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))"#)
            .expect("valid xml attr regex")
    })
}

fn tag_content_regex(tag: &str) -> Regex {
    // Only invoked with small fixed ASCII tag names via static OnceLock accessors below.
    let escaped = regex::escape(tag);
    Regex::new(&format!(r"(?is)<{escaped}(?:\s[^>]*)?>(.*?)</{escaped}>"))
        .expect("valid xml tag content regex")
}

fn title_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("title"))
}

fn link_content_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("link"))
}

fn guid_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("guid"))
}

fn id_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("id"))
}

fn pub_date_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("pubDate"))
}

fn published_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("published"))
}

fn updated_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("updated"))
}

fn dc_date_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("dc:date"))
}

fn description_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("description"))
}

fn summary_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("summary"))
}

fn content_encoded_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("content:encoded"))
}

fn content_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| tag_content_regex("content"))
}

fn unwrap_cdata(raw: &str) -> String {
    cdata_regex().replace_all(raw, "$1").into_owned()
}

/// Sanitize XML/HTML text into clean plain text (never emits raw HTML tags).
fn sanitize_xml_plain_text(raw: &str, max_chars: usize) -> Option<String> {
    let unwrapped = unwrap_cdata(raw);
    let decoded_once = decode_html_entities(&unwrapped);
    let no_scripts = script_or_style_regex().replace_all(&decoded_once, " ");
    let stripped = html_tag_regex().replace_all(&no_scripts, " ");
    let decoded_twice = decode_html_entities(&stripped);
    let final_stripped = if decoded_twice.contains('<') {
        let no_scripts_2 = script_or_style_regex().replace_all(&decoded_twice, " ");
        html_tag_regex()
            .replace_all(&no_scripts_2, " ")
            .into_owned()
    } else {
        decoded_twice
    };

    let collapsed = final_stripped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(max_chars).collect())
    }
}

fn extract_tag_plain(block: &str, re: &Regex, max_chars: usize) -> Option<String> {
    let caps = re.captures(block)?;
    let raw = caps.get(1)?.as_str();
    sanitize_xml_plain_text(raw, max_chars)
}

fn validate_feed_item_url(raw: &str, base_url: Option<&Url>) -> Option<String> {
    let unwrapped = unwrap_cdata(raw);
    let decoded = decode_html_entities(&unwrapped);
    let trimmed = decoded.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_RSS_URL_LEN
        || trimmed.chars().any(|c| c.is_control())
    {
        return None;
    }

    let parsed = match Url::parse(trimmed) {
        Ok(u) => u,
        Err(_) => base_url?.join(trimmed).ok()?,
    };

    if !matches!(parsed.scheme(), "http" | "https")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.host_str().is_none_or(|h| h.is_empty())
    {
        return None;
    }

    let out = parsed.to_string();
    if out.len() > MAX_RSS_URL_LEN {
        return None;
    }
    Some(out)
}

fn extract_atom_link_attr_url(block: &str, base_url: Option<&Url>) -> Option<String> {
    let link_re = xml_link_tag_regex();
    let attr_re = xml_attr_regex();
    let mut best: Option<(u8, String)> = None;

    for mat in link_re.find_iter(block) {
        let tag = mat.as_str();
        let mut href = String::new();
        let mut rel = String::new();
        let mut media_type = String::new();

        for cap in attr_re.captures_iter(tag) {
            let key = cap
                .get(1)
                .map(|m| m.as_str().to_ascii_lowercase())
                .unwrap_or_default();
            let val = cap
                .get(2)
                .or_else(|| cap.get(3))
                .or_else(|| cap.get(4))
                .map(|m| m.as_str().trim())
                .unwrap_or_default();
            match key.as_str() {
                "href" => href = val.to_string(),
                "rel" => rel = val.to_ascii_lowercase(),
                "type" => media_type = val.to_ascii_lowercase(),
                _ => {}
            }
        }

        if href.is_empty() {
            continue;
        }
        let Some(valid_url) = validate_feed_item_url(&href, base_url) else {
            continue;
        };

        let priority = if (rel.is_empty() || rel == "alternate") && media_type.contains("html") {
            1
        } else if rel.is_empty() || rel == "alternate" {
            2
        } else if matches!(rel.as_str(), "self" | "enclosure" | "replies" | "edit") {
            4
        } else {
            3
        };

        match &best {
            Some((best_p, _)) if *best_p <= priority => {}
            _ => best = Some((priority, valid_url)),
        }
    }

    best.map(|(_, url)| url)
}

fn extract_item_url(block: &str, base_url: Option<&Url>, is_atom: bool) -> Option<String> {
    if is_atom {
        extract_atom_link_attr_url(block, base_url)
            .or_else(|| {
                link_content_re()
                    .captures(block)
                    .and_then(|c| c.get(1))
                    .and_then(|m| validate_feed_item_url(m.as_str(), base_url))
            })
            .or_else(|| {
                id_tag_re()
                    .captures(block)
                    .and_then(|c| c.get(1))
                    .and_then(|m| validate_feed_item_url(m.as_str(), base_url))
            })
    } else {
        link_content_re()
            .captures(block)
            .and_then(|c| c.get(1))
            .and_then(|m| validate_feed_item_url(m.as_str(), base_url))
            .or_else(|| extract_atom_link_attr_url(block, base_url))
            .or_else(|| {
                guid_tag_re()
                    .captures(block)
                    .and_then(|c| c.get(1))
                    .and_then(|m| validate_feed_item_url(m.as_str(), base_url))
            })
    }
}

fn stable_item_id(raw_id: Option<String>, url: &str) -> String {
    if let Some(id) = raw_id {
        let trimmed = id.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(128).collect();
        }
    }
    let mut hasher = Sha256::new();
    hasher.update(url.as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    hex.chars().take(16).collect()
}

fn looks_like_feed_xml(xml: &str) -> bool {
    let head = xml
        .chars()
        .take(2048)
        .collect::<String>()
        .to_ascii_lowercase();
    head.contains("<rss")
        || head.contains("<feed")
        || head.contains("<channel")
        || head.contains("<rdf:rdf")
}

/// Parse RSS 2.0 (`<item>`) or Atom (`<entry>`) XML into `(feed_title, items)`.
/// Returns `None` if the input does not resemble a valid RSS/Atom feed.
pub fn parse_rss_or_atom(
    xml: &str,
    feed_url: &str,
    max_items: usize,
) -> Option<(String, Vec<RssFeedItem>)> {
    let base_url = Url::parse(feed_url).ok();
    let rss_matches: Vec<&str> = rss_item_regex()
        .captures_iter(xml)
        .filter_map(|c| c.get(1).map(|m| m.as_str()))
        .collect();
    let atom_matches: Vec<&str> = if rss_matches.is_empty() {
        atom_entry_regex()
            .captures_iter(xml)
            .filter_map(|c| c.get(1).map(|m| m.as_str()))
            .collect()
    } else {
        Vec::new()
    };

    let is_atom = rss_matches.is_empty() && !atom_matches.is_empty();
    let raw_blocks = if is_atom { &atom_matches } else { &rss_matches };

    if raw_blocks.is_empty() && !looks_like_feed_xml(xml) {
        return None;
    }

    // Extract feed-level `<title>` strictly from the header portion before the first item/entry.
    let first_block_start = if is_atom {
        atom_entry_regex().find(xml).map(|m| m.start())
    } else {
        rss_item_regex().find(xml).map(|m| m.start())
    }
    .unwrap_or(xml.len());

    let header_slice = &xml[..first_block_start];
    let fallback_title = base_url
        .as_ref()
        .and_then(|u| u.host_str())
        .map(ToString::to_string)
        .unwrap_or_else(|| "RSS 订阅".to_string());
    let feed_title = extract_tag_plain(header_slice, title_tag_re(), RSS_MAX_FEED_TITLE_CHARS)
        .unwrap_or(fallback_title);

    let limit = max_items.clamp(1, RSS_MAX_LIMIT);
    let mut items = Vec::with_capacity(raw_blocks.len().min(limit));

    for block in raw_blocks {
        if items.len() >= limit {
            break;
        }
        let Some(title) = extract_tag_plain(block, title_tag_re(), RSS_MAX_ITEM_TITLE_CHARS) else {
            continue;
        };
        let Some(url) = extract_item_url(block, base_url.as_ref(), is_atom) else {
            continue;
        };

        let raw_id = if is_atom {
            extract_tag_plain(block, id_tag_re(), 128)
        } else {
            extract_tag_plain(block, guid_tag_re(), 128)
        };
        let id = stable_item_id(raw_id, &url);

        let published_at = extract_tag_plain(block, pub_date_tag_re(), 64)
            .or_else(|| extract_tag_plain(block, published_tag_re(), 64))
            .or_else(|| extract_tag_plain(block, updated_tag_re(), 64))
            .or_else(|| extract_tag_plain(block, dc_date_tag_re(), 64));

        let desc = extract_tag_plain(block, description_tag_re(), RSS_MAX_ITEM_DESC_CHARS)
            .or_else(|| extract_tag_plain(block, summary_tag_re(), RSS_MAX_ITEM_DESC_CHARS))
            .or_else(|| extract_tag_plain(block, content_encoded_tag_re(), RSS_MAX_ITEM_DESC_CHARS))
            .or_else(|| extract_tag_plain(block, content_tag_re(), RSS_MAX_ITEM_DESC_CHARS));

        items.push(RssFeedItem {
            id,
            title,
            url,
            published_at,
            desc,
        });
    }

    Some((feed_title, items))
}

fn check_rss_rate_limit(
    state: &AppState,
    client_ip: &ClientIp,
    maybe_user: Option<&crate::middleware::auth::AuthUser>,
) -> AppResult<()> {
    match maybe_user {
        Some(user) => {
            let user_key = format!("widget_rss:user:{}", user.user_id);
            let Some(user_slot) = state.widget_rate_limiter.try_reserve_slot(
                &user_key,
                Duration::from_secs(60),
                RSS_RATE_LIMIT_PER_MIN,
            ) else {
                tracing::warn!(
                    event = "widgets.rss.rate_limited",
                    subject = %user_key,
                    "RSS proxy per-user rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "RSS 请求过于频繁，请稍后再试".to_string(),
                ));
            };

            let ip_key = format!("widget_rss:auth_ip:{}", client_ip.rate_key);
            if !state.widget_rate_limiter.check_and_record(
                &ip_key,
                Duration::from_secs(60),
                RSS_RATE_LIMIT_PER_MIN.saturating_mul(3),
            ) {
                state
                    .widget_rate_limiter
                    .rollback_slot(&user_key, user_slot);
                tracing::warn!(
                    event = "widgets.rss.ip_fallback_rate_limited",
                    client_ip = %client_ip.raw,
                    "RSS proxy authenticated IP fallback rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "RSS 请求过于频繁，请稍后再试".to_string(),
                ));
            }
        }
        None => {
            let ip_key = format!("widget_rss:ip:{}", client_ip.rate_key);
            if !state.widget_rate_limiter.check_and_record(
                &ip_key,
                Duration::from_secs(60),
                RSS_RATE_LIMIT_PER_MIN,
            ) {
                tracing::warn!(
                    event = "widgets.rss.rate_limited",
                    subject = %ip_key,
                    "RSS proxy rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "RSS 请求过于频繁，请稍后再试".to_string(),
                ));
            }
        }
    }
    Ok(())
}

pub(crate) async fn get_rss_feed(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<RssQuery>,
) -> AppResult<Json<ApiResponse<RssFeedResponse>>> {
    check_rss_rate_limit(&state, &client_ip, maybe_user.as_ref())?;

    let raw_url = params.url.trim();
    if raw_url.is_empty() {
        return Err(AppError::BadRequest("url 参数不能为空".to_string()));
    }
    if raw_url.len() > MAX_RSS_URL_LEN {
        return Err(AppError::BadRequest(format!(
            "url 长度不能超过 {MAX_RSS_URL_LEN} 字节"
        )));
    }

    let mut parsed = Url::parse(raw_url)
        .map_err(|_| AppError::BadRequest("无效的 URL，仅支持 http:// 或 https://".to_string()))?;
    validate_public_http_url(&parsed)?;
    parsed.set_fragment(None);

    let limit = params
        .limit
        .unwrap_or(RSS_DEFAULT_LIMIT)
        .clamp(1, RSS_MAX_LIMIT);

    let force_refresh = params.refresh.unwrap_or(false) && maybe_user.is_some();
    if force_refresh {
        if let Some(user) = maybe_user.as_ref() {
            if !state.widget_rate_limiter.check_and_record(
                &format!("widget_refresh:rss:user:{}", user.user_id),
                Duration::from_secs(60),
                RSS_FORCE_REFRESH_RATE_LIMIT_PER_MIN,
            ) {
                return Err(AppError::TooManyRequests(
                    "RSS 强制刷新过于频繁，请稍后再试".to_string(),
                ));
            }
        }
    }

    let feed_url = parsed.to_string();
    let host = parsed.host_str().unwrap_or("unknown").to_ascii_lowercase();
    let breaker_key = format!("widgets:rss:{host}");
    let cache_key = rss_cache_key(&feed_url);

    let tiered = TieredCache::new(&state);
    let cached_or_live = tiered
        .try_get_or_load_with(
            &cache_key,
            CacheLookupOptions {
                force_refresh,
                stale_if_error: true,
            },
            || async {
                if state.upstream_breaker.is_open(&breaker_key) {
                    return Ok(None);
                }

                let _permit = tokio::time::timeout(
                    Duration::from_secs(2),
                    Arc::clone(&state.directory_probe_semaphore).acquire_owned(),
                )
                .await
                .map_err(|_| {
                    AppError::too_many_requests_with_retry_after(
                        "订阅抓取并发请求过多，请稍后再试",
                        5,
                    )
                })?
                .map_err(|_| AppError::Internal("directory probe semaphore closed".to_string()))?;

                let resp = match state
                    .icon_http_client
                    .get(parsed.clone())
                    .header(
                        reqwest::header::ACCEPT,
                        "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1",
                    )
                    .timeout(Duration::from_secs(RSS_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    Ok(r) if r.status().is_success() => r,
                    Ok(_) => {
                        state.upstream_breaker.record_default_failure(&breaker_key);
                        return Ok(None);
                    }
                    Err(err) => {
                        if let Some(ssrf_or_dns_err) = net_guard::classify_ssrf_or_dns_error(&err) {
                            return Err(ssrf_or_dns_err);
                        }
                        state.upstream_breaker.record_default_failure(&breaker_key);
                        tracing::debug!(host = %host, error = %err.without_url(), "RSS upstream fetch failed");
                        return Ok(None);
                    }
                };

                let bytes = match read_bytes_capped(resp, RSS_MAX_BYTES).await {
                    Ok(b) => b,
                    Err(_) => {
                        state.upstream_breaker.record_default_failure(&breaker_key);
                        return Ok(None);
                    }
                };

                let xml = String::from_utf8_lossy(&bytes);
                let Some((title, items)) = parse_rss_or_atom(&xml, &feed_url, RSS_MAX_LIMIT) else {
                    state.upstream_breaker.record_default_failure(&breaker_key);
                    return Ok(None);
                };

                state.upstream_breaker.record_success(&breaker_key);
                let resp = RssFeedResponse {
                    feed_url: feed_url.clone(),
                    title,
                    updated_at: db::utc_now_rfc3339(),
                    items,
                };
                Ok::<_, AppError>(Some((resp, RSS_CACHE_TTL_SECS, RSS_CACHE_TTL_SECS)))
            },
        )
        .await?;

    let Some(mut response) = cached_or_live else {
        return Err(AppError::BadGateway(
            "无法获取或解析该 RSS 订阅源，请确认地址有效且可公开访问".to_string(),
        ));
    };
    response.items.truncate(limit);
    Ok(ApiResponse::ok(response))
}
