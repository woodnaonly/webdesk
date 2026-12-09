use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    error::{AppError, AppJson, AppQuery, AppResult},
    infra::TieredCache,
    middleware::ClientIp,
    models::{ApiResponse, AppState, SearchEngine},
    net_guard::{read_bytes_capped, read_json_capped, DEFAULT_UPSTREAM_MAX_BYTES},
    utils::{contains_cjk, encode_uri_component},
};

const SUGGEST_TIMEOUT_SECS: u64 = 3;
const SUGGEST_CACHE_TTL_SECS: i64 = 5 * 60;
const SUGGEST_RATE_LIMIT_PER_MIN: usize = 120;
const SUGGEST_MAX_QUERY_CHARS: usize = 128;
const TRANSLATE_TIMEOUT_SECS: u64 = 5;
const TRANSLATE_CACHE_TTL_SECS: i64 = 3600;
const TRANSLATE_RATE_LIMIT_PER_MIN: usize = 60;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/search/engines", get(get_engines))
        .route("/search/suggest", get(search_suggest))
        .route("/search/translate", post(translate_text))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchEnginesResponse {
    engines: Vec<SearchEngine>,
}

async fn get_engines(
    State(state): State<Arc<AppState>>,
) -> AppResult<Json<ApiResponse<SearchEnginesResponse>>> {
    Ok(ApiResponse::ok(SearchEnginesResponse {
        engines: state.presets.search_engines.clone(),
    }))
}

#[derive(Debug, Deserialize)]
struct SuggestQuery {
    #[serde(default)]
    q: String,
    #[serde(default)]
    engine: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchSuggestResponse {
    query: String,
    engine: String,
    suggestions: Vec<String>,
}

async fn search_suggest(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    AppQuery(params): AppQuery<SuggestQuery>,
) -> AppResult<Json<ApiResponse<SearchSuggestResponse>>> {
    if !state.search_rate_limiter.check_and_record(
        &format!("search_suggest:{}", client_ip.rate_key),
        Duration::from_secs(60),
        SUGGEST_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "search.suggest.rate_limited",
            client_ip = %client_ip.raw,
            "Search suggest rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "搜索建议请求过于频繁，请稍后再试".to_string(),
        ));
    }

    let query = params.q.trim().to_string();
    if query.chars().count() > SUGGEST_MAX_QUERY_CHARS {
        return Err(AppError::BadRequest(format!(
            "搜索建议关键词长度不能超过 {SUGGEST_MAX_QUERY_CHARS} 个字符"
        )));
    }
    let engine = match params
        .engine
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("bing") => "bing".to_string(),
        Some("google") => "google".to_string(),
        _ => "baidu".to_string(),
    };

    if query.is_empty() {
        return Ok(ApiResponse::ok(SearchSuggestResponse {
            query,
            engine,
            suggestions: Vec::new(),
        }));
    }

    // High-frequency keystroke suggestions stay strictly in bounded L1 memory cache + Singleflight
    let cache_key = format!("search_suggest:{}:{}", engine, query.to_lowercase());
    let tiered = TieredCache::memory_only(&state);
    let resp = tiered
        .get_or_load_mem(&cache_key, false, || async {
            let suggestions = fetch_suggestions(&state, &engine, &query).await;
            if suggestions.is_empty() {
                return None;
            }
            Some((
                SearchSuggestResponse {
                    query: query.clone(),
                    engine: engine.clone(),
                    suggestions,
                },
                SUGGEST_CACHE_TTL_SECS,
            ))
        })
        .await
        .unwrap_or_else(|| SearchSuggestResponse {
            query,
            engine,
            suggestions: Vec::new(),
        });

    Ok(ApiResponse::ok(resp))
}

async fn fetch_suggestions_from_service(
    state: &AppState,
    service_key: &str,
    url: &str,
) -> Option<Vec<String>> {
    if state.upstream_breaker.is_open(service_key) {
        return None;
    }

    let resp = match state
        .http_client
        .get(url)
        .timeout(Duration::from_secs(SUGGEST_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => {
            state.upstream_breaker.record_default_failure(service_key);
            return None;
        }
    };

    let bytes = match read_bytes_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
        Ok(b) => b,
        Err(_) => {
            state.upstream_breaker.record_default_failure(service_key);
            return None;
        }
    };

    state.upstream_breaker.record_success(service_key);
    let text = String::from_utf8_lossy(&bytes);
    Some(parse_opensearch_suggestions(&text))
}

async fn fetch_suggestions(state: &AppState, engine: &str, query: &str) -> Vec<String> {
    let encoded = encode_uri_component(query);
    let (primary_service, primary_url) = match engine {
        "bing" => (
            "search_suggest:bing",
            format!("https://api.bing.com/osjson.aspx?query={encoded}"),
        ),
        "google" => (
            "search_suggest:google",
            format!("https://suggestqueries.google.com/complete/search?client=firefox&q={encoded}"),
        ),
        _ => (
            "search_suggest:baidu",
            format!("https://suggestion.baidu.com/su?wd={encoded}&action=opensearch"),
        ),
    };

    if let Some(items) = fetch_suggestions_from_service(state, primary_service, &primary_url).await
    {
        return items;
    }

    // If google fails or is circuit-open, try bing as silent fallback
    if engine == "google" {
        let fallback_url = format!("https://api.bing.com/osjson.aspx?query={encoded}");
        if let Some(items) =
            fetch_suggestions_from_service(state, "search_suggest:bing", &fallback_url).await
        {
            return items;
        }
    }

    Vec::new()
}

fn parse_opensearch_suggestions(raw: &str) -> Vec<String> {
    let parsed: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

    parsed
        .as_array()
        .and_then(|arr| arr.get(1))
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .take(10)
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranslateRequest {
    text: String,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
    #[serde(default)]
    provider: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranslateExternalLinks {
    baidu: String,
    google: String,
    deepl: String,
    youdao: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TranslateResponse {
    text: String,
    translated_text: String,
    detected_lang: String,
    target_lang: String,
    provider: String,
    fallback_used: bool,
    external_links: TranslateExternalLinks,
}

fn translate_lang_code_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{2,16}$").expect("valid translate lang regex"))
}

pub(crate) fn validate_translate_lang_code(code: &str, field_name: &str) -> AppResult<String> {
    let trimmed = code.trim();
    if !translate_lang_code_regex().is_match(trimmed) {
        return Err(AppError::BadRequest(format!(
            "翻译语言代码 {field_name} 格式无效（需为 2~16 位字母、数字、下划线或连字符）"
        )));
    }
    Ok(trimmed.to_string())
}

async fn translate_text(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    AppJson(req): AppJson<TranslateRequest>,
) -> AppResult<Json<ApiResponse<TranslateResponse>>> {
    if !state.search_rate_limiter.check_and_record(
        &format!("search_translate:{}", client_ip.rate_key),
        Duration::from_secs(60),
        TRANSLATE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "search.translate.rate_limited",
            client_ip = %client_ip.raw,
            "Translate proxy rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "翻译请求过于频繁，请稍后再试".to_string(),
        ));
    }

    let text = req.text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::BadRequest("待翻译文本不能为空".to_string()));
    }
    if text.chars().count() > 5000 {
        return Err(AppError::BadRequest(
            "待翻译文本不能超过 5000 个字符".to_string(),
        ));
    }

    let has_cjk = contains_cjk(&text);
    let from = match req.from.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw_from) => validate_translate_lang_code(raw_from, "from")?,
        None => "auto".to_string(),
    };
    let to = match req.to.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw_to) => validate_translate_lang_code(raw_to, "to")?,
        None => {
            if has_cjk {
                "en".to_string()
            } else {
                "zh-CN".to_string()
            }
        }
    };
    let provider = req
        .provider
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "auto".to_string());

    let external_links = build_translate_links(&text, &from, &to, has_cjk);

    let mut hasher = Sha256::new();
    hasher.update(format!("{provider}|{from}|{to}|{text}").as_bytes());
    let cache_key = format!("translate:{:x}", hasher.finalize());

    let inferred_from = if from == "auto" {
        if has_cjk {
            "zh-CN".to_string()
        } else {
            "en".to_string()
        }
    } else {
        from.clone()
    };

    // High-cardinality dynamic translations stay strictly in L1 memory cache + Singleflight
    let tiered = TieredCache::memory_only(&state);
    let resp = tiered
        .get_or_load_mem(&cache_key, false, || async {
            let attempt = if provider == "mymemory" {
                match translate_via_mymemory(&state, &text, &inferred_from, &to).await {
                    Some(res) => Some(("mymemory".to_string(), res.0, res.1)),
                    None => translate_via_google(&state, &text, &from, &to)
                        .await
                        .map(|r| ("google".to_string(), r.0, r.1)),
                }
            } else {
                match translate_via_google(&state, &text, &from, &to).await {
                    Some(res) => Some(("google".to_string(), res.0, res.1)),
                    None => translate_via_mymemory(&state, &text, &inferred_from, &to)
                        .await
                        .map(|r| ("mymemory".to_string(), r.0, r.1)),
                }
            };

            let (used_provider, translated, detected) = attempt?;
            Some((
                TranslateResponse {
                    text: text.clone(),
                    translated_text: translated,
                    detected_lang: detected,
                    target_lang: to.clone(),
                    provider: used_provider,
                    fallback_used: false,
                    external_links: external_links.clone(),
                },
                TRANSLATE_CACHE_TTL_SECS,
            ))
        })
        .await
        .unwrap_or_else(|| TranslateResponse {
            text,
            translated_text: String::new(),
            detected_lang: inferred_from,
            target_lang: to,
            provider: "fallback".to_string(),
            fallback_used: true,
            external_links,
        });

    Ok(ApiResponse::ok(resp))
}

const TRANSLATE_GOOGLE_SERVICE: &str = "translate:google";
const TRANSLATE_MYMEMORY_SERVICE: &str = "translate:mymemory";

async fn translate_via_google(
    state: &AppState,
    text: &str,
    from: &str,
    to: &str,
) -> Option<(String, String)> {
    if state.upstream_breaker.is_open(TRANSLATE_GOOGLE_SERVICE) {
        return None;
    }

    let encoded = encode_uri_component(text);
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl={}&tl={}&dt=t&q={}",
        encode_uri_component(from),
        encode_uri_component(to),
        encoded
    );

    let resp = match state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(TRANSLATE_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => {
            state
                .upstream_breaker
                .record_default_failure(TRANSLATE_GOOGLE_SERVICE);
            return None;
        }
    };

    let body: Value = match read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
        Ok(v) => v,
        Err(_) => {
            state
                .upstream_breaker
                .record_default_failure(TRANSLATE_GOOGLE_SERVICE);
            return None;
        }
    };
    state
        .upstream_breaker
        .record_success(TRANSLATE_GOOGLE_SERVICE);
    let segments = body.as_array()?.first()?.as_array()?;
    let mut translated = String::new();
    for seg in segments {
        if let Some(part) = seg
            .as_array()
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
        {
            translated.push_str(part);
        }
    }
    if translated.trim().is_empty() {
        return None;
    }

    let detected = body
        .as_array()
        .and_then(|arr| arr.get(2))
        .and_then(|v| v.as_str())
        .unwrap_or(from)
        .to_string();

    Some((translated, detected))
}

async fn translate_via_mymemory(
    state: &AppState,
    text: &str,
    from: &str,
    to: &str,
) -> Option<(String, String)> {
    let mm_from = normalize_mymemory_lang(from);
    let mm_to = normalize_mymemory_lang(to);
    if mm_from.eq_ignore_ascii_case(mm_to) {
        return Some((text.to_string(), mm_from.to_string()));
    }

    if state.upstream_breaker.is_open(TRANSLATE_MYMEMORY_SERVICE) {
        return None;
    }

    let url = format!(
        "https://api.mymemory.translated.net/get?q={}&langpair={}|{}",
        encode_uri_component(text),
        encode_uri_component(mm_from),
        encode_uri_component(mm_to)
    );

    let resp = match state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(TRANSLATE_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => {
            state
                .upstream_breaker
                .record_default_failure(TRANSLATE_MYMEMORY_SERVICE);
            return None;
        }
    };

    let body: Value = match read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
        Ok(v) => v,
        Err(_) => {
            state
                .upstream_breaker
                .record_default_failure(TRANSLATE_MYMEMORY_SERVICE);
            return None;
        }
    };
    state
        .upstream_breaker
        .record_success(TRANSLATE_MYMEMORY_SERVICE);
    let status = body
        .get("responseStatus")
        .and_then(|v| v.as_i64())
        .unwrap_or(200);
    if status != 200 {
        return None;
    }

    let translated = body
        .get("responseData")
        .and_then(|d| d.get("translatedText"))
        .and_then(|v| v.as_str())?
        .trim()
        .to_string();
    if translated.is_empty() {
        return None;
    }

    Some((translated, mm_from.to_string()))
}

fn normalize_mymemory_lang(lang: &str) -> &str {
    match lang.to_ascii_lowercase().as_str() {
        "zh" | "zh-cn" | "zh-hans" => "zh-CN",
        "zh-tw" | "zh-hant" => "zh-TW",
        "en" | "en-us" | "en-gb" => "en",
        "ja" | "jp" => "ja",
        "ko" | "kr" => "ko",
        "fr" => "fr",
        "de" => "de",
        "es" => "es",
        "ru" => "ru",
        _ => lang,
    }
}

fn build_translate_links(
    text: &str,
    from: &str,
    to: &str,
    has_cjk: bool,
) -> TranslateExternalLinks {
    let encoded = encode_uri_component(text);
    let baidu_to = if to.to_ascii_lowercase().starts_with("zh") {
        "zh"
    } else if to.to_ascii_lowercase().starts_with("ja") {
        "jp"
    } else {
        to
    };
    let deepl_from = if from == "auto" {
        if has_cjk {
            "zh"
        } else {
            "en"
        }
    } else if from.to_ascii_lowercase().starts_with("zh") {
        "zh"
    } else {
        from
    };
    let deepl_to = if to.to_ascii_lowercase().starts_with("zh") {
        "zh"
    } else {
        to
    };

    TranslateExternalLinks {
        baidu: format!(
            "https://fanyi.baidu.com/#auto/{}/{encoded}",
            encode_uri_component(baidu_to)
        ),
        google: format!(
            "https://translate.google.com/?sl={}&tl={}&text={encoded}",
            encode_uri_component(from),
            encode_uri_component(to)
        ),
        deepl: format!(
            "https://www.deepl.com/translator#{}/{}/{encoded}",
            encode_uri_component(deepl_from),
            encode_uri_component(deepl_to)
        ),
        youdao: "https://fanyi.youdao.com/".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_opensearch_suggestions_trims_filters_and_caps_at_10() {
        let raw = r#"["rust", [" rust ", "", "axum", "tokio", "sqlx", "5", "6", "7", "8", "9", "10", "11", "12"]]"#;
        let parsed = parse_opensearch_suggestions(raw);
        assert_eq!(parsed.len(), 10);
        assert_eq!(parsed[0], "rust");
        assert_eq!(parsed[1], "axum");
        assert!(parse_opensearch_suggestions("not-json").is_empty());
        assert!(parse_opensearch_suggestions(r#"{"not":"array"}"#).is_empty());
    }

    #[test]
    fn validate_translate_lang_code_enforces_strict_pattern() {
        for valid in ["auto", "en", "zh-CN", "zh_Hans", "ja", "pt-BR"] {
            assert_eq!(validate_translate_lang_code(valid, "from").unwrap(), valid);
        }
        for invalid in [
            "",
            "a",
            "en&tl=fr",
            "zh/../../etc",
            "en?x=1",
            "toolonglanguagecode123",
            "zh cn",
        ] {
            assert!(
                validate_translate_lang_code(invalid, "to").is_err(),
                "expected invalid lang code {invalid:?} to fail"
            );
        }
    }

    #[test]
    fn normalize_mymemory_lang_and_external_links_encode_safely() {
        assert_eq!(normalize_mymemory_lang("zh"), "zh-CN");
        assert_eq!(normalize_mymemory_lang("ZH-HANT"), "zh-TW");
        assert_eq!(normalize_mymemory_lang("en-US"), "en");
        assert_eq!(normalize_mymemory_lang("jp"), "ja");
        assert_eq!(normalize_mymemory_lang("kr"), "ko");
        assert_eq!(normalize_mymemory_lang("it"), "it");

        let links = build_translate_links("hello world & rust", "auto", "zh-CN", false);
        assert!(links.baidu.starts_with("https://fanyi.baidu.com/#auto/zh/"));
        assert!(links.baidu.contains("%26"));
        assert!(links
            .google
            .starts_with("https://translate.google.com/?sl=auto&tl=zh-CN&text="));
        assert!(links
            .deepl
            .starts_with("https://www.deepl.com/translator#en/zh/"));
        assert_eq!(links.youdao, "https://fanyi.youdao.com/");
    }
}
