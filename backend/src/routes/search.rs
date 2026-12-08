use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    extract::{ConnectInfo, State},
    http::HeaderMap,
    routing::{get, post},
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    error::{AppError, AppJson, AppQuery, AppResult},
    models::{ApiResponse, AppState, SearchEngine},
    net_guard::{read_bytes_capped, read_json_capped, DEFAULT_UPSTREAM_MAX_BYTES},
    utils::{contains_cjk, encode_uri_component, extract_client_ip, normalize_rate_limit_ip},
};

const SUGGEST_TIMEOUT_SECS: u64 = 3;
const SUGGEST_CACHE_TTL_SECS: i64 = 5 * 60;
const SUGGEST_RATE_LIMIT_PER_MIN: usize = 120;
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
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    AppQuery(params): AppQuery<SuggestQuery>,
) -> AppResult<Json<ApiResponse<SearchSuggestResponse>>> {
    let client_ip = extract_client_ip(
        &req_headers,
        conn.map(|Extension(ConnectInfo(a))| a),
        &state.config,
    );
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    if !state
        .check_rate_limit(
            format!("search_suggest:{rate_ip}"),
            Duration::from_secs(60),
            SUGGEST_RATE_LIMIT_PER_MIN,
        )
        .await
    {
        tracing::warn!(
            event = "search.suggest.rate_limited",
            client_ip = %client_ip,
            "Search suggest rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "搜索建议请求过于频繁，请稍后再试".to_string(),
        ));
    }

    let query = params.q.trim().to_string();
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

    // High-frequency keystroke suggestions stay strictly in bounded memory cache + Singleflight
    let cache_key = format!("search_suggest:{}:{}", engine, query.to_lowercase());
    if let Some(val) = state.mem_cache_get(&cache_key).await {
        if let Ok(resp) = serde_json::from_value::<SearchSuggestResponse>(val) {
            return Ok(ApiResponse::ok(resp));
        }
    }

    let flight_lock = state.acquire_singleflight(&cache_key);
    let _flight_guard = flight_lock.lock().await;

    if let Some(val) = state.mem_cache_get(&cache_key).await {
        if let Ok(resp) = serde_json::from_value::<SearchSuggestResponse>(val) {
            return Ok(ApiResponse::ok(resp));
        }
    }

    let suggestions = fetch_suggestions(&state.http_client, &engine, &query).await;
    let resp = SearchSuggestResponse {
        query,
        engine,
        suggestions,
    };

    if !resp.suggestions.is_empty() {
        if let Ok(val) = serde_json::to_value(&resp) {
            state
                .mem_cache_set(cache_key, val, SUGGEST_CACHE_TTL_SECS)
                .await;
        }
    }

    Ok(ApiResponse::ok(resp))
}

async fn fetch_suggestions(client: &reqwest::Client, engine: &str, query: &str) -> Vec<String> {
    let encoded = encode_uri_component(query);
    let url = match engine {
        "bing" => format!("https://api.bing.com/osjson.aspx?query={encoded}"),
        "google" => {
            format!("https://suggestqueries.google.com/complete/search?client=firefox&q={encoded}")
        }
        _ => format!("https://suggestion.baidu.com/su?wd={encoded}&action=opensearch"),
    };

    let resp = match client
        .get(&url)
        .timeout(Duration::from_secs(SUGGEST_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => {
            // If google fails, try bing as silent fallback
            if engine == "google" {
                let fallback_url = format!("https://api.bing.com/osjson.aspx?query={encoded}");
                match client
                    .get(&fallback_url)
                    .timeout(Duration::from_secs(SUGGEST_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    Ok(r) if r.status().is_success() => r,
                    _ => return Vec::new(),
                }
            } else {
                return Vec::new();
            }
        }
    };

    let bytes = match read_bytes_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
        Ok(b) => b,
        Err(_) => return Vec::new(),
    };

    let text = String::from_utf8_lossy(&bytes);
    parse_opensearch_suggestions(&text)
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

async fn translate_text(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    AppJson(req): AppJson<TranslateRequest>,
) -> AppResult<Json<ApiResponse<TranslateResponse>>> {
    let client_ip = extract_client_ip(
        &req_headers,
        conn.map(|Extension(ConnectInfo(a))| a),
        &state.config,
    );
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    if !state
        .check_rate_limit(
            format!("search_translate:{rate_ip}"),
            Duration::from_secs(60),
            TRANSLATE_RATE_LIMIT_PER_MIN,
        )
        .await
    {
        tracing::warn!(
            event = "search.translate.rate_limited",
            client_ip = %client_ip,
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
    let from = req
        .from
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("auto")
        .to_string();
    let to = req
        .to
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            if has_cjk {
                "en".to_string()
            } else {
                "zh-CN".to_string()
            }
        });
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

    // High-cardinality dynamic translations stay strictly in L1 memory cache + Singleflight
    if let Some(val) = state.mem_cache_get(&cache_key).await {
        if let Ok(resp) = serde_json::from_value::<TranslateResponse>(val) {
            return Ok(ApiResponse::ok(resp));
        }
    }

    let flight_lock = state.acquire_singleflight(&cache_key);
    let _flight_guard = flight_lock.lock().await;

    if let Some(val) = state.mem_cache_get(&cache_key).await {
        if let Ok(resp) = serde_json::from_value::<TranslateResponse>(val) {
            return Ok(ApiResponse::ok(resp));
        }
    }

    let inferred_from = if from == "auto" {
        if has_cjk {
            "zh-CN".to_string()
        } else {
            "en".to_string()
        }
    } else {
        from.clone()
    };

    let attempt = if provider == "mymemory" {
        match translate_via_mymemory(&state.http_client, &text, &inferred_from, &to).await {
            Some(res) => Some(("mymemory".to_string(), res.0, res.1)),
            None => translate_via_google(&state.http_client, &text, &from, &to)
                .await
                .map(|r| ("google".to_string(), r.0, r.1)),
        }
    } else {
        match translate_via_google(&state.http_client, &text, &from, &to).await {
            Some(res) => Some(("google".to_string(), res.0, res.1)),
            None => translate_via_mymemory(&state.http_client, &text, &inferred_from, &to)
                .await
                .map(|r| ("mymemory".to_string(), r.0, r.1)),
        }
    };

    let resp = match attempt {
        Some((used_provider, translated, detected)) => {
            let r = TranslateResponse {
                text,
                translated_text: translated,
                detected_lang: detected,
                target_lang: to,
                provider: used_provider,
                fallback_used: false,
                external_links,
            };
            if let Ok(val) = serde_json::to_value(&r) {
                state
                    .mem_cache_set(cache_key, val, TRANSLATE_CACHE_TTL_SECS)
                    .await;
            }
            r
        }
        None => TranslateResponse {
            text,
            translated_text: String::new(),
            detected_lang: inferred_from,
            target_lang: to,
            provider: "fallback".to_string(),
            fallback_used: true,
            external_links,
        },
    };

    Ok(ApiResponse::ok(resp))
}

async fn translate_via_google(
    client: &reqwest::Client,
    text: &str,
    from: &str,
    to: &str,
) -> Option<(String, String)> {
    let encoded = encode_uri_component(text);
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl={}&tl={}&dt=t&q={}",
        encode_uri_component(from),
        encode_uri_component(to),
        encoded
    );

    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(TRANSLATE_TIMEOUT_SECS))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let body: Value = read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES)
        .await
        .ok()?;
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
    client: &reqwest::Client,
    text: &str,
    from: &str,
    to: &str,
) -> Option<(String, String)> {
    let mm_from = normalize_mymemory_lang(from);
    let mm_to = normalize_mymemory_lang(to);
    if mm_from.eq_ignore_ascii_case(mm_to) {
        return Some((text.to_string(), mm_from.to_string()));
    }

    let url = format!(
        "https://api.mymemory.translated.net/get?q={}&langpair={}|{}",
        encode_uri_component(text),
        encode_uri_component(mm_from),
        encode_uri_component(mm_to)
    );

    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(TRANSLATE_TIMEOUT_SECS))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let body: Value = read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES)
        .await
        .ok()?;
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
        baidu: format!("https://fanyi.baidu.com/#auto/{baidu_to}/{encoded}"),
        google: format!(
            "https://translate.google.com/?sl={}&tl={}&text={encoded}",
            encode_uri_component(from),
            encode_uri_component(to)
        ),
        deepl: format!("https://www.deepl.com/translator#{deepl_from}/{deepl_to}/{encoded}"),
        youdao: "https://fanyi.youdao.com/".to_string(),
    }
}
