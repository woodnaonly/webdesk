use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::net_guard::{self, validate_public_http_url};

const FALLBACK_COLORS: &[&str] = &[
    "#3B82F6", "#6366F1", "#8B5CF6", "#EC4899", "#EF4444", "#F97316", "#F59E0B", "#10B981",
    "#14B8A6", "#06B6D4", "#0EA5E9", "#64748B",
];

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HtmlMeta {
    pub theme_color: Option<String>,
    pub og_title: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CheckEmbedResponse {
    pub embeddable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Compute the deterministic SHA-256 cache key for `/directory/fetch-icon`.
pub fn fetch_icon_cache_key(normalized_url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(normalized_url.as_bytes());
    format!("fetch_icon:v1:{:x}", hasher.finalize())
}

/// Compute the deterministic SHA-256 cache key for `/directory/check-embed`.
pub fn check_embed_cache_key(normalized_url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(normalized_url.as_bytes());
    format!("embed:v1:{:x}", hasher.finalize())
}

pub(crate) fn host_with_optional_port(url: &Url) -> String {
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

fn html_meta_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<meta\b[^>]*>").expect("valid html meta tag regex"))
}

fn html_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#)
            .expect("valid html attribute regex")
    })
}

fn clean_meta_text(raw: &str, max_chars: usize) -> Option<String> {
    let cleaned = decode_html_entities(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.chars().take(max_chars).collect())
    }
}

/// Validate and normalize `#RGB` or `#RRGGBB` hex theme colors into uppercase `#RRGGBB`.
pub fn normalize_hex_theme_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix('#')?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    match hex.len() {
        3 => {
            let mut out = String::with_capacity(7);
            out.push('#');
            for ch in hex.chars() {
                let upper = ch.to_ascii_uppercase();
                out.push(upper);
                out.push(upper);
            }
            Some(out)
        }
        6 => Some(format!("#{}", hex.to_ascii_uppercase())),
        _ => None,
    }
}

pub fn extract_html_title(html: &str) -> Option<String> {
    let caps = html_title_regex().captures(html)?;
    let raw = caps.get(1)?.as_str();
    clean_meta_text(raw, 80)
}

/// Extract `<meta name="theme-color">`, `<meta property="og:title">`,
/// and `<meta name="description">` / `<meta property="og:description">` from HTML.
pub fn extract_html_meta(html: &str) -> HtmlMeta {
    let meta_re = html_meta_tag_regex();
    let attr_re = html_attr_regex();

    let mut theme_color_unconditioned: Option<String> = None;
    let mut theme_color_fallback: Option<String> = None;
    let mut og_title: Option<String> = None;
    let mut meta_desc: Option<String> = None;
    let mut og_desc: Option<String> = None;

    for mat in meta_re.find_iter(html) {
        let tag = mat.as_str();
        let mut name = String::new();
        let mut property = String::new();
        let mut content = String::new();
        let mut has_media = false;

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
                "name" => name = val.to_ascii_lowercase(),
                "property" => property = val.to_ascii_lowercase(),
                "content" => content = val.to_string(),
                "media" if !val.is_empty() => has_media = true,
                _ => {}
            }
        }

        if content.is_empty() {
            continue;
        }

        if name == "theme-color" {
            if let Some(hex) = normalize_hex_theme_color(&content) {
                if !has_media && theme_color_unconditioned.is_none() {
                    theme_color_unconditioned = Some(hex);
                } else if theme_color_fallback.is_none() {
                    theme_color_fallback = Some(hex);
                }
            }
        } else if (property == "og:title" || name == "og:title") && og_title.is_none() {
            og_title = clean_meta_text(&content, 80);
        } else if name == "description" && meta_desc.is_none() {
            meta_desc = clean_meta_text(&content, 140);
        } else if (property == "og:description" || name == "og:description") && og_desc.is_none() {
            og_desc = clean_meta_text(&content, 140);
        }
    }

    HtmlMeta {
        theme_color: theme_color_unconditioned.or(theme_color_fallback),
        og_title,
        description: meta_desc.or(og_desc),
    }
}

pub(crate) fn extract_best_icon(html: &str, base_url: &Url) -> Option<String> {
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

pub(crate) fn decode_html_entities(input: &str) -> String {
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

pub(crate) fn color_for_domain(domain: &str) -> String {
    let hash: usize = domain.bytes().fold(5381usize, |acc, b| {
        acc.wrapping_mul(33).wrapping_add(b as usize)
    });
    FALLBACK_COLORS[hash % FALLBACK_COLORS.len()].to_string()
}

pub(crate) fn domain_display_title(domain: &str) -> String {
    let trimmed = domain.strip_prefix("www.").unwrap_or(domain);
    let first = trimmed.split('.').next().unwrap_or(trimmed);
    let mut chars = first.chars();
    match chars.next() {
        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
        None => domain.to_string(),
    }
}

pub(crate) fn make_icon_text(title: &str, domain: &str) -> String {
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

pub(crate) fn classify_embed_fetch_error(err: reqwest::Error) -> CheckEmbedResponse {
    if let Some(ssrf_or_dns) = net_guard::classify_ssrf_or_dns_error(&err) {
        return CheckEmbedResponse {
            embeddable: false,
            reason: Some(ssrf_or_dns.to_string()),
        };
    }
    // Obscure timeout vs connection-refused differences so check-embed cannot act as a third-party port-liveness oracle,
    // and strip URL query strings from reqwest::Error before logging.
    tracing::debug!(error = %err.without_url(), "check-embed upstream probe failed");
    CheckEmbedResponse {
        embeddable: false,
        reason: Some("目标站点无法连接或响应异常，建议在新标签页中打开".to_string()),
    }
}
