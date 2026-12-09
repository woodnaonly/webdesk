use std::{sync::Arc, time::Duration};

use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use sqlx::{QueryBuilder, Sqlite};
use url::Url;

use crate::{
    error::{AppError, AppQuery, AppResult},
    infra::{tiered_cache::CacheLookupOptions, TieredCache},
    middleware::{auth::OptionalAuthUser, ClientIp},
    models::{
        default_desktop_config_from_presets, ApiResponse, AppState, DirectoryCategoriesResponse,
        DirectoryCategory, DirectoryCategoryRow, DirectoryLink, DirectoryLinkRow,
        DirectoryLinksResponse, DirectoryPresetsResponse, RoleCategory,
    },
    net_guard,
};

mod probe;

pub use crate::net_guard::{is_disallowed_ip, validate_public_http_url};
pub(crate) use probe::decode_html_entities;
pub use probe::{
    check_embed_cache_key, evaluate_embed_headers, extract_html_meta, extract_html_title,
    fetch_icon_cache_key, normalize_hex_theme_color, CheckEmbedResponse, FetchIconResponse,
    HtmlMeta,
};

use probe::{
    classify_embed_fetch_error, color_for_domain, domain_display_title, extract_best_icon,
    host_with_optional_port, make_icon_text,
};

const FETCH_ICON_MAX_BYTES: usize = 512 * 1024;
const FETCH_ICON_CACHE_TTL_OK: i64 = 24 * 3600;
const FETCH_ICON_CACHE_TTL_FALLBACK: i64 = 10 * 60;
const CHECK_EMBED_CACHE_TTL_SECS: i64 = 24 * 3600;
const CHECK_EMBED_ERR_CACHE_TTL_SECS: i64 = 5 * 60;
const MAX_DIRECTORY_PAGE: i64 = 10_000;
const MAX_QUERY_LEN_CHARS: usize = 128;
const MAX_PROXY_URL_LEN: usize = 2048;
const DIRECTORY_LINKS_RATE_LIMIT_PER_MIN: usize = 120;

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
) -> AppResult<(HeaderMap, Json<ApiResponse<DirectoryCategoriesResponse>>)> {
    let rows: Vec<DirectoryCategoryRow> = sqlx::query_as(
        r#"
        SELECT id, name, kind, icon, sort_order
        FROM directory_categories
        ORDER BY sort_order ASC, id ASC
        "#,
    )
    .fetch_all(&state.read_db)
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

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=300"),
    );

    Ok((
        headers,
        ApiResponse::ok(DirectoryCategoriesResponse { categories, roles }),
    ))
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

#[derive(Debug, sqlx::FromRow)]
struct DirectoryLinkWithTotalRow {
    id: String,
    name: String,
    url: String,
    description: String,
    category_id: String,
    role_tag: Option<String>,
    icon: Option<String>,
    bg_color: Option<String>,
    icon_text: Option<String>,
    sort_order: i64,
    total_count: i64,
}

async fn get_links(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<DirectoryLinksQuery>,
) -> AppResult<Json<ApiResponse<DirectoryLinksResponse>>> {
    let subject = match maybe_user.as_ref() {
        Some(u) => format!("user:{}", u.user_id),
        None => format!("ip:{}", client_ip.rate_key),
    };
    if !state.proxy_rate_limiter.check_and_record(
        &format!("directory_links:{subject}"),
        Duration::from_secs(60),
        DIRECTORY_LINKS_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "directory.links.rate_limited",
            subject = %subject,
            "Directory links query rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "目录查询过于频繁，请稍后再试".to_string(),
        ));
    }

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

    if let Some(kw) = keyword {
        if kw.chars().count() > MAX_QUERY_LEN_CHARS {
            return Err(AppError::BadRequest(format!(
                "搜索关键词长度不能超过 {MAX_QUERY_LEN_CHARS} 个字符"
            )));
        }
    }

    // Single-pass query with `COUNT(*) OVER()` eliminates double full-table scan on normal pages.
    let mut list_qb: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order, COUNT(*) OVER() AS total_count FROM directory_links WHERE 1=1",
    );
    append_link_filters(&mut list_qb, category, role, keyword);
    list_qb.push(" ORDER BY sort_order ASC, id ASC LIMIT ");
    list_qb.push_bind(limit);
    list_qb.push(" OFFSET ");
    list_qb.push_bind(offset);

    let rows: Vec<DirectoryLinkWithTotalRow> =
        list_qb.build_query_as().fetch_all(&state.read_db).await?;

    let total = if let Some(first) = rows.first() {
        first.total_count
    } else if offset > 0 {
        let mut count_qb: QueryBuilder<Sqlite> =
            QueryBuilder::new("SELECT COUNT(*) FROM directory_links WHERE 1=1");
        append_link_filters(&mut count_qb, category, role, keyword);
        count_qb
            .build_query_scalar()
            .fetch_one(&state.read_db)
            .await?
    } else {
        0
    };

    let items: Vec<DirectoryLink> = rows
        .into_iter()
        .map(|r| {
            DirectoryLink::from(DirectoryLinkRow {
                id: r.id,
                name: r.name,
                url: r.url,
                description: r.description,
                category_id: r.category_id,
                role_tag: r.role_tag,
                icon: r.icon,
                bg_color: r.bg_color,
                icon_text: r.icon_text,
                sort_order: r.sort_order,
            })
        })
        .collect();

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

async fn check_directory_proxy_rate_limit(
    state: &AppState,
    action: &str,
    client_ip: &ClientIp,
    maybe_user: Option<&crate::middleware::auth::AuthUser>,
) -> AppResult<()> {
    let require_auth = state
        .runtime_settings
        .read()
        .await
        .directory_proxy_require_auth;
    if require_auth && maybe_user.is_none() {
        return Err(AppError::Unauthorized(
            "当前服务器仅允许已登录用户使用站点探测接口".to_string(),
        ));
    }

    let limit = state.config.directory_proxy_rate_limit_per_min;
    match maybe_user {
        Some(u) => {
            let user_key = format!("{action}:user:{}", u.user_id);
            let Some(user_slot) = state.proxy_rate_limiter.try_reserve_slot(
                &user_key,
                Duration::from_secs(60),
                limit,
            ) else {
                tracing::warn!(
                    event = "directory.proxy.rate_limited",
                    action = %action,
                    subject = %user_key,
                    "Directory outbound proxy per-user rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "请求过于频繁，请稍后再试".to_string(),
                ));
            };

            // Retain a looser per-IP fallback ceiling even for authenticated requests to defend against
            // multi-account rotation from a single client IP.
            let ip_fallback_limit = limit.saturating_mul(3).max(limit);
            let ip_key = format!("{action}:auth_ip:{}", client_ip.rate_key);
            if !state.proxy_rate_limiter.check_and_record(
                &ip_key,
                Duration::from_secs(60),
                ip_fallback_limit,
            ) {
                state.proxy_rate_limiter.rollback_slot(&user_key, user_slot);
                tracing::warn!(
                    event = "directory.proxy.ip_fallback_rate_limited",
                    action = %action,
                    client_ip = %client_ip.raw,
                    "Directory outbound proxy authenticated per-IP fallback rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "请求过于频繁，请稍后再试".to_string(),
                ));
            }
        }
        None => {
            let ip_key = format!("{action}:ip:{}", client_ip.rate_key);
            if !state
                .proxy_rate_limiter
                .check_and_record(&ip_key, Duration::from_secs(60), limit)
            {
                tracing::warn!(
                    event = "directory.proxy.rate_limited",
                    action = %action,
                    subject = %ip_key,
                    "Directory outbound proxy rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "请求过于频繁，请稍后再试".to_string(),
                ));
            }
        }
    }
    Ok(())
}

fn is_html_content_type(headers: &reqwest::header::HeaderMap) -> bool {
    headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| {
            let media = ct
                .split(';')
                .next()
                .unwrap_or(ct)
                .trim()
                .to_ascii_lowercase();
            media == "text/html" || media == "application/xhtml+xml"
        })
        .unwrap_or(false)
}

fn redact_url_for_log(url: &Url) -> String {
    format!(
        "{}://{}{}",
        url.scheme(),
        host_with_optional_port(url),
        url.path()
    )
}

async fn acquire_directory_probe_permit(
    state: &AppState,
    action: &str,
) -> AppResult<tokio::sync::OwnedSemaphorePermit> {
    tokio::time::timeout(
        Duration::from_secs(2),
        Arc::clone(&state.directory_probe_semaphore).acquire_owned(),
    )
    .await
    .map_err(|_| {
        tracing::warn!(
            event = "directory.proxy.concurrency_limited",
            action = %action,
            "Directory outbound probe concurrency limit exhausted (429)"
        );
        AppError::too_many_requests_with_retry_after("站点探测并发请求过多，请稍后再试", 5)
    })?
    .map_err(|_| AppError::Internal("directory probe semaphore closed".to_string()))
}

async fn fetch_icon(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<FetchIconQuery>,
) -> AppResult<Json<ApiResponse<FetchIconResponse>>> {
    check_directory_proxy_rate_limit(&state, "fetch_icon", &client_ip, maybe_user.as_ref()).await?;

    let raw_url = params.url.trim();
    if raw_url.is_empty() {
        return Err(AppError::BadRequest("url 参数不能为空".to_string()));
    }
    if raw_url.len() > MAX_PROXY_URL_LEN {
        return Err(AppError::BadRequest(format!(
            "url 长度不能超过 {MAX_PROXY_URL_LEN} 字节"
        )));
    }

    let mut parsed = Url::parse(raw_url)
        .map_err(|_| AppError::BadRequest("无效的 URL，仅支持 http:// 或 https://".to_string()))?;

    validate_public_http_url(&parsed)?;
    parsed.set_fragment(None);

    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少有效域名".to_string()))?
        .to_ascii_lowercase();

    let normalized_url = parsed.to_string();
    let safe_log_url = redact_url_for_log(&parsed);
    let cache_key = fetch_icon_cache_key(&normalized_url);

    let tiered = TieredCache::memory_only(&state);
    let result = tiered
        .try_get_or_load_with(&cache_key, CacheLookupOptions::default(), || async {
            let _probe_permit = acquire_directory_probe_permit(&state, "fetch_icon").await?;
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
                theme_color: None,
                description: None,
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
                    if resp.status().is_success() && is_html_content_type(resp.headers()) {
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
                        let meta = extract_html_meta(&html);
                        if let Some(title) = extract_html_title(&html).or(meta.og_title) {
                            result.title = title;
                        }
                        result.theme_color = meta.theme_color;
                        result.description = meta.description;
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
                    tracing::debug!(url = %safe_log_url, error = %err.without_url(), "fetch-icon HTTP request fell back to default icon");
                }
            }

            let ttl = if result.fetched {
                FETCH_ICON_CACHE_TTL_OK
            } else {
                FETCH_ICON_CACHE_TTL_FALLBACK
            };

            Ok::<_, AppError>(Some((result, ttl, ttl.min(600))))
        })
        .await?
        .ok_or_else(|| {
            AppError::Internal("fetch_icon cache loader returned empty response".to_string())
        })?;

    Ok(ApiResponse::ok(result))
}

#[derive(Debug, Deserialize)]
struct CheckEmbedQuery {
    url: String,
}

async fn check_embed(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<CheckEmbedQuery>,
) -> AppResult<Json<ApiResponse<CheckEmbedResponse>>> {
    check_directory_proxy_rate_limit(&state, "check_embed", &client_ip, maybe_user.as_ref())
        .await?;

    let raw_url = params.url.trim();
    if raw_url.is_empty() {
        return Err(AppError::BadRequest("url 参数不能为空".to_string()));
    }
    if raw_url.len() > MAX_PROXY_URL_LEN {
        return Err(AppError::BadRequest(format!(
            "url 长度不能超过 {MAX_PROXY_URL_LEN} 字节"
        )));
    }

    let mut parsed = Url::parse(raw_url)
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

    parsed.set_fragment(None);
    let normalized_url = parsed.to_string();
    let cache_key = check_embed_cache_key(&normalized_url);

    let tiered = TieredCache::memory_only(&state);
    let result = tiered
        .try_get_or_load_with(&cache_key, CacheLookupOptions::default(), || async {
            let _probe_permit = acquire_directory_probe_permit(&state, "check_embed").await?;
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
                            classify_embed_fetch_error(err),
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
                                classify_embed_fetch_error(get_err),
                                CHECK_EMBED_ERR_CACHE_TTL_SECS,
                            ),
                        }
                    }
                }
            };

            Ok::<_, AppError>(Some((result, ttl, ttl)))
        })
        .await?
        .ok_or_else(|| {
            AppError::Internal("check_embed cache loader returned empty response".to_string())
        })?;

    Ok(ApiResponse::ok(result))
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
