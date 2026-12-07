use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::{QueryBuilder, Sqlite};
use url::Url;

use crate::{
    db,
    error::{AppError, AppResult},
    models::{
        default_desktop_config, ApiResponse, AppState, DirectoryCategoriesResponse,
        DirectoryCategory, DirectoryCategoryRow, DirectoryLink, DirectoryLinkRow,
        DirectoryLinksResponse, DirectoryPresetsResponse, RoleCategory,
    },
    seed::load_presets_with_fallback,
};

const FETCH_ICON_MAX_BYTES: usize = 512 * 1024;
const FETCH_ICON_TIMEOUT_SECS: u64 = 5;
const FETCH_ICON_CACHE_TTL_OK: i64 = 24 * 3600;
const FETCH_ICON_CACHE_TTL_FALLBACK: i64 = 10 * 60;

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
            let clean_id = row
                .id
                .strip_prefix("role:")
                .unwrap_or(&row.id)
                .to_string();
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
    Query(params): Query<DirectoryLinksQuery>,
) -> AppResult<Json<ApiResponse<DirectoryLinksResponse>>> {
    let page = params.page.unwrap_or(1).max(1);
    let limit = params.limit.unwrap_or(40).clamp(1, 200);
    let offset = (page - 1) * limit;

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
        let pattern = format!("%{kw}%");
        qb.push(" AND (LOWER(name) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") OR LOWER(description) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") OR LOWER(url) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") OR LOWER(category_id) LIKE LOWER(");
        qb.push_bind(pattern.clone());
        qb.push(") OR LOWER(COALESCE(role_tag, '')) LIKE LOWER(");
        qb.push_bind(pattern);
        qb.push("))");
    }
}

async fn get_presets(
    State(state): State<Arc<AppState>>,
) -> AppResult<Json<ApiResponse<DirectoryPresetsResponse>>> {
    let presets = load_presets_with_fallback(&state.config.presets_path).ok();
    let fallback_cfg = default_desktop_config(&state.config.presets_path);

    let resp = match presets {
        Some(p) => DirectoryPresetsResponse {
            default_desktop_pages: if p.default_desktop_pages.is_empty() {
                fallback_cfg.pages
            } else {
                p.default_desktop_pages
            },
            default_dock: if p.default_dock.is_empty() {
                fallback_cfg.dock
            } else {
                p.default_dock
            },
            search_engines: if p.search_engines.is_empty() {
                fallback_cfg.search_engines
            } else {
                p.search_engines
            },
            default_settings: p.default_settings.unwrap_or(fallback_cfg.settings),
            default_widget_data: p.default_widget_data.unwrap_or(fallback_cfg.widget_data),
        },
        None => DirectoryPresetsResponse {
            default_desktop_pages: fallback_cfg.pages,
            default_dock: fallback_cfg.dock,
            search_engines: fallback_cfg.search_engines,
            default_settings: fallback_cfg.settings,
            default_widget_data: fallback_cfg.widget_data,
        },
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

async fn fetch_icon(
    State(state): State<Arc<AppState>>,
    Query(params): Query<FetchIconQuery>,
) -> AppResult<Json<ApiResponse<FetchIconResponse>>> {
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

    // Check resolved IPs for SSRF protection (only reject if DNS resolves to private/local IPs)
    if let Some(port) = parsed.port_or_known_default() {
        if let Ok(Ok(addrs)) = tokio::time::timeout(
            Duration::from_secs(2),
            tokio::net::lookup_host((host.as_str(), port)),
        )
        .await
        {
            let resolved: Vec<IpAddr> = addrs.map(|a| a.ip()).collect();
            if !resolved.is_empty() && resolved.iter().any(|ip| is_disallowed_ip(*ip)) {
                return Err(AppError::BadRequest(
                    "禁止访问内网或本地地址".to_string(),
                ));
            }
        }
    }

    let normalized_url = parsed.to_string();
    let cache_key = format!("fetch_icon:{normalized_url}");

    if let Some(cached) = state.mem_cache_get(&cache_key).await {
        if let Ok(resp) = serde_json::from_value::<FetchIconResponse>(cached) {
            return Ok(ApiResponse::ok(resp));
        }
    }
    if let Some(cached_str) = db::cache_get(&state.db, &cache_key).await {
        if let Ok(resp) = serde_json::from_str::<FetchIconResponse>(&cached_str) {
            if let Ok(val) = serde_json::to_value(&resp) {
                state.mem_cache_set(cache_key, val, 300).await;
            }
            return Ok(ApiResponse::ok(resp));
        }
    }

    let origin = format!("{}://{}", parsed.scheme(), host_with_optional_port(&parsed));
    let fallback_color = color_for_domain(&host);
    let domain_label = domain_display_title(&host);
    let default_icon = format!("{origin}/favicon.ico");

    let fetch_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(FETCH_ICON_TIMEOUT_SECS))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 3 {
                return attempt.stop();
            }
            if validate_public_http_url(attempt.url()).is_err() {
                return attempt.error("blocked redirect to private or invalid URL");
            }
            attempt.follow()
        }))
        .build()
        .unwrap_or_else(|_| state.http_client.clone());

    let mut result = FetchIconResponse {
        url: normalized_url.clone(),
        domain: host.clone(),
        title: domain_label.clone(),
        icon: default_icon.clone(),
        fallback_color: fallback_color.clone(),
        icon_text: make_icon_text(&domain_label, &host),
        fetched: false,
    };

    if let Ok(mut resp) = fetch_client
        .get(parsed.clone())
        .header(
            reqwest::header::ACCEPT,
            "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        )
        .send()
        .await
    {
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

fn host_with_optional_port(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

pub fn validate_public_http_url(url: &Url) -> AppResult<()> {
    match url.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "仅支持 http:// 或 https:// 协议".to_string(),
            ))
        }
    }

    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少主机名".to_string()))?;
    let host_lower = host.trim_matches(['[', ']']).to_ascii_lowercase();

    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower == "metadata.google.internal"
    {
        return Err(AppError::BadRequest(
            "禁止访问内网或本地地址".to_string(),
        ));
    }

    if let Ok(ip) = host_lower.parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err(AppError::BadRequest(
                "禁止访问内网或本地地址".to_string(),
            ));
        }
    }

    Ok(())
}

pub fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_disallowed_ipv4(v4),
        IpAddr::V6(v6) => is_disallowed_ipv6(v6),
    }
}

fn is_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_documentation()
        // Shared Address Space (CGNAT) 100.64.0.0/10
        || (a == 100 && (64..=127).contains(&b))
        // Current network 0.0.0.0/8
        || a == 0
}

fn is_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_disallowed_ipv4(v4);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // Unique local address fc00::/7
        || (seg0 & 0xfe00) == 0xfc00
        // Link-local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
}

fn extract_html_title(html: &str) -> Option<String> {
    let re = Regex::new(r"(?is)<title[^>]*>(.*?)</title>").ok()?;
    let caps = re.captures(html)?;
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
    let link_re = Regex::new(r"(?is)<link\b[^>]*>").ok()?;
    let attr_re = Regex::new(r#"(?is)([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#).ok()?;

    let mut best: Option<(u8, String)> = None;

    for mat in link_re.find_iter(html) {
        let tag = mat.as_str();
        let mut rel = String::new();
        let mut href = String::new();

        for cap in attr_re.captures_iter(tag) {
            let key = cap.get(1).map(|m| m.as_str().to_ascii_lowercase()).unwrap_or_default();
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
            Ok(u) if matches!(u.scheme(), "http" | "https") => u.to_string(),
            _ => continue,
        };

        match &best {
            Some((best_p, _)) if *best_p <= priority => {}
            _ => best = Some((priority, resolved)),
        }
    }

    best.map(|(_, url)| url)
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn color_for_domain(domain: &str) -> String {
    let hash: usize = domain
        .bytes()
        .fold(5381usize, |acc, b| acc.wrapping_mul(33).wrapping_add(b as usize));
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
