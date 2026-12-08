use std::{
    net::SocketAddr,
    sync::{Arc, OnceLock},
    time::Duration,
};

use axum::{
    extract::{ConnectInfo, State},
    http::HeaderMap,
    routing::get,
    Extension, Json, Router,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{QueryBuilder, Sqlite};
use url::Url;

use crate::{
    db,
    error::{AppError, AppQuery, AppResult},
    middleware::auth::OptionalAuthUser,
    models::{
        default_desktop_config_from_presets, ApiResponse, AppState, DirectoryCategoriesResponse,
        DirectoryCategory, DirectoryCategoryRow, DirectoryLink, DirectoryLinkRow,
        DirectoryLinksResponse, DirectoryPresetsResponse, RoleCategory, MAX_MEMORY_CACHE_TTL_SECS,
    },
    net_guard,
    utils::{extract_client_ip, normalize_rate_limit_ip},
};

pub use crate::net_guard::{is_disallowed_ip, validate_public_http_url};

const FETCH_ICON_MAX_BYTES: usize = 512 * 1024;
const FETCH_ICON_CACHE_TTL_OK: i64 = 24 * 3600;
const FETCH_ICON_CACHE_TTL_FALLBACK: i64 = 10 * 60;
const CHECK_EMBED_CACHE_TTL_SECS: i64 = 24 * 3600;
const CHECK_EMBED_ERR_CACHE_TTL_SECS: i64 = 5 * 60;
const MAX_DIRECTORY_PAGE: i64 = 10_000;

const FALLBACK_COLORS: &[&str] = &[
    "#3B82F6", "#6366F1", "#8B5CF6", "#EC4899", "#EF4444", "#F97316", "#F59E0B", "#10B981",
    "#14B8A6", "#06B6D4", "#0EA5E9", "#64748B",
];

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/directory/categories", get(get_categories))
        .route("/directory/links", get(get_links))
        .route("/directory/presets", get(get_presets))
        .route("/directory/fetch-icon", get(fetch_icon))
        .route("/directory/check-embed", get(check_embed))
}

async fn get_categories(
    State(state): State<Arc<AppState>>,
) -> AppResult<Json<ApiResponse<DirectoryCategoriesResponse>>> {
    let rows: Vec<DirectoryCategoryRow> = sqlx::query_as(
        r#"
        SELECT id, name, kind, icon, sort_order
        FROM directory_categories
        ORDER BY sort_order ASC, id ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    let mut categories = Vec::new();
    let mut roles = Vec::new();

    for row in rows {
        if row.kind == "role" {
            let clean_id = row.id.strip_prefix("role:").unwrap_or(&row.id).to_string();
            roles.push(RoleCategory {
                id: clean_id,
                name: row.name,
                sort_order: row.sort_order,
            });
        } else {
            categories.push(DirectoryCategory {
                id: row.id,
                name: row.name,
                icon: row.icon,
                sort_order: row.sort_order,
            });
        }
    }

    Ok(ApiResponse::ok(DirectoryCategoriesResponse {
        categories,
        roles,
    }))
}

#[derive(Debug, Deserialize)]
struct DirectoryLinksQuery {
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    page: Option<i64>,
    #[serde(default)]
    limit: Option<i64>,
}

async fn get_links(
    State(state): State<Arc<AppState>>,
    AppQuery(params): AppQuery<DirectoryLinksQuery>,
) -> AppResult<Json<ApiResponse<DirectoryLinksResponse>>> {
    let page = params.page.unwrap_or(1).clamp(1, MAX_DIRECTORY_PAGE);
    let limit = params.limit.unwrap_or(40).clamp(1, 200);
    let offset = page.saturating_sub(1).saturating_mul(limit);

    let category = params
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));
    let role = params
        .role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"));
    let keyword = params.q.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut count_qb: QueryBuilder<Sqlite> =
        QueryBuilder::new("SELECT COUNT(*) FROM directory_links WHERE 1=1");
    append_link_filters(&mut count_qb, category, role, keyword);

    let total: i64 = count_qb.build_query_scalar().fetch_one(&state.db).await?;

    let mut list_qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order FROM directory_links WHERE 1=1",
    );
    append_link_filters(&mut list_qb, category, role, keyword);
    list_qb.push(" ORDER BY sort_order ASC, id ASC LIMIT ");
    list_qb.push_bind(limit);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<DirectoryLinkRow> = list_qb.build_query_as().fetch_all(&state.db).await?;
    let items: Vec<DirectoryLink> = rows.into_iter().map(DirectoryLink::from).collect();

    Ok(ApiResponse::ok(DirectoryLinksResponse {
        items,
        total,
        page,
        limit,
    }))
}

fn escape_like_pattern(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len() + 2);
    escaped.push('%');
    for ch in raw.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped.push('%');
    escaped
}

fn append_link_filters<'a>(
    qb: &mut QueryBuilder<'a, Sqlite>,
    category: Option<&'a str>,
    role: Option<&'a str>,
    keyword: Option<&'a str>,
) {
    if let Some(cat) = category {
        qb.push(" AND category_id = ");
        qb.push_bind(cat);
    }
    if let Some(r) = role {
        qb.push(" AND role_tag = ");
        qb.push_bind(r);
    }
    if let Some(kw) = keyword {
        let pattern = escape_like_pattern(kw);
        qb.push(" AND (LOWER(name) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") ESCAPE '\\' OR LOWER(description) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") ESCAPE '\\' OR LOWER(url) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") ESCAPE '\\' OR LOWER(category_id) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") ESCAPE '\\' OR LOWER(COALESCE(role_tag, '')) LIKE LOWER(");
        qb.push_bind(pattern);
        qb.push(") ESCAPE '\\')");
    }
}

async fn get_presets(
    State(state): State<Arc<AppState>>,
) -> AppResult<Json<ApiResponse<DirectoryPresetsResponse>>> {
    let p = state.presets.as_ref();
    let fallback_cfg = default_desktop_config_from_presets(p);

    let resp = DirectoryPresetsResponse {
        default_desktop_pages: fallback_cfg.pages,
        default_dock: fallback_cfg.dock,
        search_engines: fallback_cfg.search_engines,
        default_settings: fallback_cfg.settings,
        default_widget_data: fallback_cfg.widget_data,
    };

    Ok(ApiResponse::ok(resp))
}

#[derive(Debug, Deserialize)]
struct FetchIconQuery {
    url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchIconResponse {
    pub url: String,
    pub domain: String,
    pub title: String,
    pub icon: String,
    pub fallback_color: String,
    pub icon_text: String,
    pub fetched: bool,
}

async fn check_directory_proxy_rate_limit(
    state: &AppState,
    action: &str,
    headers: &HeaderMap,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    maybe_user: Option<&crate::middleware::auth::AuthUser>,
) -> AppResult<()> {
    let subject = match maybe_user {
        Some(u) => format!("user:{}", u.user_id),
        None => {
            let ip = extract_client_ip(
                headers,
                conn.map(|Extension(ConnectInfo(a))| a),
                &state.config,
            );
            let rate_ip = normalize_rate_limit_ip(&ip);
            format!("ip:{rate_ip}")
        }
    };
    let mut limiter = state.proxy_rate_limiter.lock().await;
    if !limiter.check_and_record_with_window(
        format!("{action}:{subject}"),
        Duration::from_secs(60),
        state.config.directory_proxy_rate_limit_per_min,
    ) {
        tracing::warn!(
            event = "directory.proxy.rate_limited",
            action = %action,
            subject = %subject,
            "Directory outbound proxy rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "请求过于频繁，请稍后再试".to_string(),
        ));
    }
    Ok(())
}

async fn fetch_icon(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<FetchIconQuery>,
) -> AppResult<Json<ApiResponse<FetchIconResponse>>> {
    check_directory_proxy_rate_limit(
        &state,
        "fetch_icon",
        &req_headers,
        conn,
        maybe_user.as_ref(),
    )
    .await?;

    let raw_url = params.url.trim();
    if raw_url.is_empty() {
        return Err(AppError::BadRequest("url 参数不能为空".to_string()));
    }

    let parsed = Url::parse(raw_url)
        .map_err(|_| AppError::BadRequest("无效的 URL，仅支持 http:// 或 https://".to_string()))?;

    validate_public_http_url(&parsed)?;

    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少有效域名".to_string()))?
        .to_ascii_lowercase();

    let normalized_url = parsed.to_string();
    let cache_key = format!("fetch_icon:{normalized_url}");

    if let Some(cached) = get_cached_fetch_icon(&state, &cache_key).await {
        return Ok(ApiResponse::ok(cached));
    }

    // Singleflight coalescing: prevent concurrent thundering-herd icon scrapes on the same target URL
    let flight_lock = state.acquire_singleflight(&cache_key);
    let _flight_guard = flight_lock.lock().await;

    if let Some(cached) = get_cached_fetch_icon(&state, &cache_key).await {
        return Ok(ApiResponse::ok(cached));
    }

    let origin = format!("{}://{}", parsed.scheme(), host_with_optional_port(&parsed));
    let fallback_color = color_for_domain(&host);
    let domain_label = domain_display_title(&host);
    let default_icon = format!("{origin}/favicon.ico");

    let mut result = FetchIconResponse {
        url: normalized_url.clone(),
        domain: host.clone(),
        title: domain_label.clone(),
        icon: default_icon,
        fallback_color,
        icon_text: make_icon_text(&domain_label, &host),
        fetched: false,
    };

    // Reuse shared SSRF-safe `state.icon_http_client` (with SafeDnsResolver + safe redirects).
    // Fail-closed: if DNS resolution fails or resolves/redirects to a non-public IP, reject with 400!
    match state
        .icon_http_client
        .get(parsed.clone())
        .header(
            reqwest::header::ACCEPT,
            "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        )
        .send()
        .await
    {
        Ok(mut resp) => {
            if resp.status().is_success() {
                let final_url = resp.url().clone();
                let mut body_bytes = Vec::new();
                while let Ok(Some(chunk)) = resp.chunk().await {
                    let remaining = FETCH_ICON_MAX_BYTES.saturating_sub(body_bytes.len());
                    if remaining == 0 {
                        break;
                    }
                    if chunk.len() <= remaining {
                        body_bytes.extend_from_slice(&chunk);
                    } else {
                        body_bytes.extend_from_slice(&chunk[..remaining]);
                        break;
                    }
                }

                let html = String::from_utf8_lossy(&body_bytes);
                if let Some(title) = extract_html_title(&html) {
                    result.title = title;
                }
                if let Some(icon_href) = extract_best_icon(&html, &final_url) {
                    result.icon = icon_href;
                } else {
                    let final_origin = format!(
                        "{}://{}",
                        final_url.scheme(),
                        host_with_optional_port(&final_url)
                    );
                    result.icon = format!("{final_origin}/favicon.ico");
                }
                result.icon_text = make_icon_text(&result.title, &host);
                result.fetched = true;
            }
        }
        Err(err) => {
            if let Some(ssrf_or_dns_err) = net_guard::classify_ssrf_or_dns_error(&err) {
                return Err(ssrf_or_dns_err);
            }
            tracing::debug!(url = %normalized_url, error = %err, "fetch-icon HTTP request fell back to default icon");
        }
    }

    let ttl = if result.fetched {
        FETCH_ICON_CACHE_TTL_OK
    } else {
        FETCH_ICON_CACHE_TTL_FALLBACK
    };

    if let Ok(json_str) = serde_json::to_string(&result) {
        let _ = db::cache_set(&state.db, &cache_key, &json_str, ttl).await;
    }
    if let Ok(val) = serde_json::to_value(&result) {
        state.mem_cache_set(cache_key, val, ttl.min(600)).await;
    }

    Ok(ApiResponse::ok(result))
}

async fn get_cached_fetch_icon(state: &AppState, cache_key: &str) -> Option<FetchIconResponse> {
    if let Some(cached) = state.mem_cache_get(cache_key).await {
        if let Ok(resp) = serde_json::from_value::<FetchIconResponse>(cached) {
            return Some(resp);
        }
    }
    if let Some((cached_str, remaining_ttl)) = db::cache_get_with_ttl(&state.db, cache_key).await {
        if let Ok(resp) = serde_json::from_str::<FetchIconResponse>(&cached_str) {
            if let Ok(val) = serde_json::to_value(&resp) {
                let mem_ttl = (remaining_ttl.min(MAX_MEMORY_CACHE_TTL_SECS as u64) as i64).max(1);
                state
                    .mem_cache_set(cache_key.to_string(), val, mem_ttl)
                    .await;
            }
            return Some(resp);
        }
    }
    None
}

fn host_with_optional_port(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

fn html_title_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)<title[^>]*>(.*?)</title>").expect("valid html title regex")
    })
}

fn html_link_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<link\b[^>]*>").expect("valid html link tag regex"))
}

fn html_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#)
            .expect("valid html attribute regex")
    })
}

fn extract_html_title(html: &str) -> Option<String> {
    let caps = html_title_regex().captures(html)?;
    let raw = caps.get(1)?.as_str();
    let cleaned = decode_html_entities(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(80).collect())
    }
}

fn extract_best_icon(html: &str, base_url: &Url) -> Option<String> {
    let link_re = html_link_tag_regex();
    let attr_re = html_attr_regex();

    let mut best: Option<(u8, String)> = None;

    for mat in link_re.find_iter(html) {
        let tag = mat.as_str();
        let mut rel = String::new();
        let mut href = String::new();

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

            if key == "rel" {
                rel = val.to_ascii_lowercase();
            } else if key == "href" {
                href = val.to_string();
            }
        }

        if href.is_empty() || rel.is_empty() {
            continue;
        }

        let priority = if rel.contains("apple-touch-icon") {
            1
        } else if rel.contains("shortcut icon") {
            2
        } else if rel.split_whitespace().any(|tok| tok == "icon") {
            3
        } else {
            continue;
        };

        let resolved = match base_url.join(&href) {
            Ok(u) if validate_public_http_url(&u).is_ok() => u.to_string(),
            _ => continue,
        };

        match &best {
            Some((best_p, _)) if *best_p <= priority => {}
            _ => best = Some((priority, resolved)),
        }
    }

    best.map(|(_, url)| url)
}

fn html_numeric_entity_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));?")
            .expect("valid html numeric entity regex")
    })
}

fn decode_html_entities(input: &str) -> String {
    let decoded_numeric =
        html_numeric_entity_regex().replace_all(input, |caps: &regex::Captures| {
            let code = if let Some(hex) = caps.get(1) {
                u32::from_str_radix(hex.as_str(), 16).ok()
            } else if let Some(dec) = caps.get(2) {
                dec.as_str().parse::<u32>().ok()
            } else {
                None
            };

            match code.and_then(char::from_u32) {
                Some(ch) if ch != '\0' && (!ch.is_control() || ch.is_whitespace()) => {
                    ch.to_string()
                }
                _ => " ".to_string(),
            }
        });

    decoded_numeric
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&copy;", "©")
        .replace("&reg;", "®")
        .replace("&amp;", "&")
}

fn color_for_domain(domain: &str) -> String {
    let hash: usize = domain.bytes().fold(5381usize, |acc, b| {
        acc.wrapping_mul(33).wrapping_add(b as usize)
    });
    FALLBACK_COLORS[hash % FALLBACK_COLORS.len()].to_string()
}

fn domain_display_title(domain: &str) -> String {
    let trimmed = domain.strip_prefix("www.").unwrap_or(domain);
    let first = trimmed.split('.').next().unwrap_or(trimmed);
    let mut chars = first.chars();
    match chars.next() {
        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
        None => domain.to_string(),
    }
}

fn make_icon_text(title: &str, domain: &str) -> String {
    let source = if !title.trim().is_empty() {
        title.trim()
    } else {
        domain.strip_prefix("www.").unwrap_or(domain)
    };
    let chars: Vec<char> = source
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
        .collect();
    if chars.is_empty() {
        return "W".to_string();
    }
    if chars[0] as u32 > 127 {
        chars.into_iter().take(2).collect()
    } else {
        chars
            .into_iter()
            .take(2)
            .collect::<String>()
            .to_ascii_uppercase()
    }
}

// ============================================================================
// Iframe Embed Security Header Preflight (`GET /api/v1/directory/check-embed`)
// ============================================================================

#[derive(Debug, Deserialize)]
struct CheckEmbedQuery {
    url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckEmbedResponse {
    pub embeddable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Evaluate `Content-Security-Policy` (`frame-ancestors`) and `X-Frame-Options` response headers
/// to determine whether a third-party URL allows embedding inside an `<iframe>`.
pub fn evaluate_embed_headers(headers: &axum::http::HeaderMap) -> CheckEmbedResponse {
    let mut saw_permissive_frame_ancestors = false;

    for csp_val in headers.get_all(axum::http::header::CONTENT_SECURITY_POLICY) {
        let Ok(csp_str) = csp_val.to_str() else {
            continue;
        };
        for directive in csp_str.split(';') {
            let mut tokens = directive.split_whitespace();
            let Some(name) = tokens.next() else {
                continue;
            };
            if !name.eq_ignore_ascii_case("frame-ancestors") {
                continue;
            }

            let ancestors: Vec<&str> = tokens.collect();
            if ancestors.is_empty()
                || ancestors
                    .iter()
                    .any(|t| t.eq_ignore_ascii_case("'none'") || t.eq_ignore_ascii_case("none"))
            {
                return CheckEmbedResponse {
                    embeddable: false,
                    reason: Some(
                        "目标站点 CSP frame-ancestors 设为 'none'，禁止被嵌入".to_string(),
                    ),
                };
            }

            let allows_broad = ancestors.iter().any(|t| {
                matches!(
                    t.to_ascii_lowercase().as_str(),
                    "*" | "https:" | "https://*" | "http:" | "http://*"
                )
            });

            if !allows_broad {
                return CheckEmbedResponse {
                    embeddable: false,
                    reason: Some(format!(
                        "目标站点 CSP frame-ancestors 限制了允许嵌入的来源 ({})",
                        ancestors.join(" ")
                    )),
                };
            }

            saw_permissive_frame_ancestors = true;
        }
    }

    // Per W3C CSP Level 2/3, an explicit permissive `frame-ancestors` overrides legacy `X-Frame-Options`.
    if !saw_permissive_frame_ancestors {
        for xfo_val in headers.get_all("x-frame-options") {
            let Ok(xfo_str) = xfo_val.to_str() else {
                continue;
            };
            for part in xfo_str.split(',') {
                let token = part.trim();
                if token.is_empty() {
                    continue;
                }
                let upper = token.to_ascii_uppercase();
                if upper == "DENY" {
                    return CheckEmbedResponse {
                        embeddable: false,
                        reason: Some(
                            "目标站点设置了 X-Frame-Options: DENY，禁止在页内小窗中嵌入"
                                .to_string(),
                        ),
                    };
                }
                if upper == "SAMEORIGIN" {
                    return CheckEmbedResponse {
                        embeddable: false,
                        reason: Some(
                            "目标站点设置了 X-Frame-Options: SAMEORIGIN，仅允许同源页面嵌入"
                                .to_string(),
                        ),
                    };
                }
                if upper.starts_with("ALLOW-FROM") {
                    return CheckEmbedResponse {
                        embeddable: false,
                        reason: Some(
                            "目标站点设置了 X-Frame-Options: ALLOW-FROM，限制了嵌入来源"
                                .to_string(),
                        ),
                    };
                }
            }
        }
    }

    CheckEmbedResponse {
        embeddable: true,
        reason: None,
    }
}

async fn check_embed(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<CheckEmbedQuery>,
) -> AppResult<Json<ApiResponse<CheckEmbedResponse>>> {
    check_directory_proxy_rate_limit(
        &state,
        "check_embed",
        &req_headers,
        conn,
        maybe_user.as_ref(),
    )
    .await?;

    let raw_url = params.url.trim();
    if raw_url.is_empty() {
        return Err(AppError::BadRequest("url 参数不能为空".to_string()));
    }

    let parsed = Url::parse(raw_url)
        .map_err(|_| AppError::BadRequest("无效的 URL，仅支持 http:// 或 https://".to_string()))?;

    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(AppError::BadRequest(
            "仅支持 http:// 或 https:// 协议".to_string(),
        ));
    }

    if parsed.host_str().is_none() {
        return Err(AppError::BadRequest("URL 缺少有效域名".to_string()));
    }

    // SSRF static check: gracefully return `embeddable: false` with reason instead of throwing 500
    if let Err(ssrf_err) = validate_public_http_url(&parsed) {
        return Ok(ApiResponse::ok(CheckEmbedResponse {
            embeddable: false,
            reason: Some(ssrf_err.to_string()),
        }));
    }

    let normalized_url = parsed.to_string();
    let mut hasher = Sha256::new();
    hasher.update(normalized_url.as_bytes());
    let cache_key = format!("embed:v1:{:x}", hasher.finalize());

    if let Some(cached) = get_cached_check_embed(&state, &cache_key).await {
        return Ok(ApiResponse::ok(cached));
    }

    let flight_lock = state.acquire_singleflight(&cache_key);
    let _flight_guard = flight_lock.lock().await;

    if let Some(cached) = get_cached_check_embed(&state, &cache_key).await {
        return Ok(ApiResponse::ok(cached));
    }

    // Step 1: Send HEAD request via SSRF-guarded `icon_http_client` to inspect headers without body transfer.
    // Step 2: If server rejects HEAD (e.g. 405 / 501 / 403 without framing headers), send GET and drop body immediately.
    let head_attempt = state.icon_http_client.head(parsed.clone()).send().await;

    let (result, ttl) = match head_attempt {
        Ok(resp)
            if !matches!(resp.status().as_u16(), 405 | 501)
                && (resp.status().is_success()
                    || resp.headers().contains_key("x-frame-options")
                    || resp
                        .headers()
                        .contains_key(axum::http::header::CONTENT_SECURITY_POLICY)) =>
        {
            (
                evaluate_embed_headers(resp.headers()),
                CHECK_EMBED_CACHE_TTL_SECS,
            )
        }
        Ok(_) => {
            match state
                .icon_http_client
                .get(parsed)
                .header(
                    reqwest::header::ACCEPT,
                    "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                )
                .send()
                .await
            {
                Ok(get_resp) => {
                    let evaluated = evaluate_embed_headers(get_resp.headers());
                    // Drop `get_resp` right here without reading body chunks
                    drop(get_resp);
                    (evaluated, CHECK_EMBED_CACHE_TTL_SECS)
                }
                Err(err) => (
                    classify_embed_fetch_error(&err),
                    CHECK_EMBED_ERR_CACHE_TTL_SECS,
                ),
            }
        }
        Err(err) => {
            if let Some(ssrf_err) = net_guard::classify_ssrf_or_dns_error(&err) {
                (
                    CheckEmbedResponse {
                        embeddable: false,
                        reason: Some(ssrf_err.to_string()),
                    },
                    CHECK_EMBED_ERR_CACHE_TTL_SECS,
                )
            } else {
                // Retry once with GET in case target server drops HEAD connections at TCP level
                match state
                    .icon_http_client
                    .get(parsed)
                    .header(
                        reqwest::header::ACCEPT,
                        "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
                    )
                    .send()
                    .await
                {
                    Ok(get_resp) => {
                        let evaluated = evaluate_embed_headers(get_resp.headers());
                        drop(get_resp);
                        (evaluated, CHECK_EMBED_CACHE_TTL_SECS)
                    }
                    Err(get_err) => (
                        classify_embed_fetch_error(&get_err),
                        CHECK_EMBED_ERR_CACHE_TTL_SECS,
                    ),
                }
            }
        }
    };

    if let Ok(json_str) = serde_json::to_string(&result) {
        let _ = db::cache_set(&state.db, &cache_key, &json_str, ttl).await;
    }
    if let Ok(val) = serde_json::to_value(&result) {
        state.mem_cache_set(cache_key, val, ttl).await;
    }

    Ok(ApiResponse::ok(result))
}

async fn get_cached_check_embed(state: &AppState, cache_key: &str) -> Option<CheckEmbedResponse> {
    if let Some(cached) = state.mem_cache_get(cache_key).await {
        if let Ok(resp) = serde_json::from_value::<CheckEmbedResponse>(cached) {
            return Some(resp);
        }
    }
    if let Some((cached_str, remaining_ttl)) = db::cache_get_with_ttl(&state.db, cache_key).await {
        if let Ok(resp) = serde_json::from_str::<CheckEmbedResponse>(&cached_str) {
            if let Ok(val) = serde_json::to_value(&resp) {
                let mem_ttl = (remaining_ttl.min(MAX_MEMORY_CACHE_TTL_SECS as u64) as i64).max(1);
                state
                    .mem_cache_set(cache_key.to_string(), val, mem_ttl)
                    .await;
            }
            return Some(resp);
        }
    }
    None
}

fn classify_embed_fetch_error(err: &reqwest::Error) -> CheckEmbedResponse {
    if let Some(ssrf_or_dns) = net_guard::classify_ssrf_or_dns_error(err) {
        return CheckEmbedResponse {
            embeddable: false,
            reason: Some(ssrf_or_dns.to_string()),
        };
    }
    // Obscure timeout vs connection-refused differences so check-embed cannot act as a third-party port-liveness oracle
    tracing::debug!(error = %err, "check-embed upstream probe failed");
    CheckEmbedResponse {
        embeddable: false,
        reason: Some("目标站点无法连接或响应异常，建议在新标签页中打开".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{header, HeaderMap, HeaderValue};

    #[test]
    fn evaluate_embed_headers_handles_xfo_and_csp_frame_ancestors() {
        // 1. Clean headers -> embeddable: true
        let empty = HeaderMap::new();
        assert_eq!(
            evaluate_embed_headers(&empty),
            CheckEmbedResponse {
                embeddable: true,
                reason: None
            }
        );

        // 2. X-Frame-Options: DENY -> false
        let mut xfo_deny = HeaderMap::new();
        xfo_deny.insert("x-frame-options", HeaderValue::from_static("DENY"));
        let res_deny = evaluate_embed_headers(&xfo_deny);
        assert!(!res_deny.embeddable);
        assert!(res_deny.reason.unwrap().contains("DENY"));

        // 3. X-Frame-Options: sameorigin -> false
        let mut xfo_same = HeaderMap::new();
        xfo_same.insert("x-frame-options", HeaderValue::from_static("sameorigin"));
        let res_same = evaluate_embed_headers(&xfo_same);
        assert!(!res_same.embeddable);
        assert!(res_same.reason.unwrap().contains("SAMEORIGIN"));

        // 4. CSP without frame-ancestors -> embeddable: true
        let mut csp_other = HeaderMap::new();
        csp_other.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'self'; img-src *"),
        );
        assert!(evaluate_embed_headers(&csp_other).embeddable);

        // 5. CSP frame-ancestors 'none' -> false
        let mut csp_none = HeaderMap::new();
        csp_none.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'self'; frame-ancestors 'none'"),
        );
        let res_csp_none = evaluate_embed_headers(&csp_none);
        assert!(!res_csp_none.embeddable);
        assert!(res_csp_none.reason.unwrap().contains("frame-ancestors"));

        // 6. CSP frame-ancestors 'self' https://example.com -> false
        let mut csp_self = HeaderMap::new();
        csp_self.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors 'self' https://example.com"),
        );
        assert!(!evaluate_embed_headers(&csp_self).embeddable);

        // 7. CSP frame-ancestors * (or https:) overrides legacy X-Frame-Options: SAMEORIGIN -> true
        let mut csp_wildcard = HeaderMap::new();
        csp_wildcard.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("frame-ancestors *"),
        );
        csp_wildcard.insert("x-frame-options", HeaderValue::from_static("SAMEORIGIN"));
        assert!(evaluate_embed_headers(&csp_wildcard).embeddable);
    }

    #[test]
    fn extract_best_icon_filters_out_intranet_and_non_public_urls() {
        let base = Url::parse("https://example.com/page").unwrap();
        let html_intranet_and_public = r#"
            <html>
              <head>
                <link rel="apple-touch-icon" href="http://127.0.0.1:8080/internal.png">
                <link rel="shortcut icon" href="http://169.254.169.254/latest/meta-data">
                <link rel="icon" href="http://[64:ff9b::192.168.1.1]/icon.ico">
                <link rel="icon" href="/assets/public-icon.png">
              </head>
            </html>
        "#;
        assert_eq!(
            extract_best_icon(html_intranet_and_public, &base).as_deref(),
            Some("https://example.com/assets/public-icon.png")
        );

        let html_only_intranet = r#"
            <link rel="icon" href="http://192.168.1.1/favicon.ico">
            <link rel="apple-touch-icon" href="http://localhost:3000/apple.png">
        "#;
        assert_eq!(extract_best_icon(html_only_intranet, &base), None);
    }

    #[test]
    fn decode_html_entities_supports_decimal_and_hex_numeric_entities() {
        assert_eq!(
            decode_html_entities(
                "&#20013;&#25991; &mdash; &#x4E2D;&#x6587; &#39;Rust&#x27; &amp;lt;ok&amp;gt;"
            ),
            "中文 — 中文 'Rust' &lt;ok&gt;"
        );
        assert_eq!(
            extract_html_title("<title>  &#x4E91;&#26700;&#38754; &amp; WebDesk  </title>")
                .as_deref(),
            Some("云桌面 & WebDesk")
        );
    }
}
