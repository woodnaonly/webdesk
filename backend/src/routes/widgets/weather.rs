use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    extract::{ConnectInfo, State},
    http::HeaderMap,
    Extension, Json,
};
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppQuery, AppResult},
    infra::{tiered_cache::CacheLookupOptions, TieredCache},
    middleware::auth::OptionalAuthUser,
    models::{ApiResponse, AppState},
    utils::{contains_cjk, extract_client_ip, normalize_rate_limit_ip},
};

mod cities;
mod upstream;

pub(crate) use cities::{match_builtin_cities, normalize_city_query};
pub(crate) use upstream::build_fallback_weather;
pub use upstream::map_wmo_code;

use cities::{clean_display_city_name, find_nearest_builtin_city, popular_builtin_cities};
use upstream::{fetch_open_meteo_forecast, fetch_open_meteo_geocoding, reverse_geocode_coords};

const WEATHER_CACHE_TTL_SECS: i64 = 30 * 60;
const CITY_SEARCH_CACHE_TTL_SECS: i64 = 24 * 60 * 60;
const WEATHER_ANON_RATE_LIMIT_PER_MIN: usize = 60;
const WEATHER_USER_RATE_LIMIT_PER_MIN: usize = 120;
const WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN: usize = 60;
const WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN: usize = 8;

#[derive(Debug, Deserialize)]
pub(crate) struct WeatherQuery {
    #[serde(default)]
    city: Option<String>,
    #[serde(default)]
    lat: Option<f64>,
    #[serde(default)]
    lon: Option<f64>,
    #[serde(default)]
    refresh: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CitySearchQuery {
    #[serde(default)]
    q: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCityCandidate {
    pub name: String,
    pub admin1: Option<String>,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCitiesResponse {
    pub items: Vec<WeatherCityCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherDailyItem {
    pub date: String,
    pub temp_max: f64,
    pub temp_min: f64,
    pub weather_code: i64,
    pub condition_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sunrise: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sunset: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherResponse {
    pub city: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
    pub temperature: f64,
    pub feels_like: f64,
    pub humidity: i64,
    pub wind_speed: f64,
    pub weather_code: i64,
    pub condition_text: String,
    pub icon: String,
    pub daily: Vec<WeatherDailyItem>,
    pub updated_at: String,
    pub is_fallback: bool,
}

/// Round geographic coordinates to 2 decimal places (~1.1 km grid) and normalize `-0.0` to `0.0`
/// so high-precision random coordinate queries coalesce cleanly instead of exhausting SQLite cache storage.
pub fn round_coord_2dp(v: f64) -> f64 {
    let rounded = (v * 100.0).round() / 100.0;
    if rounded == 0.0 {
        0.0
    } else {
        rounded
    }
}

pub fn build_weather_coords_cache_key(lat: f64, lon: f64) -> (f64, f64, String) {
    let r_lat = round_coord_2dp(lat);
    let r_lon = round_coord_2dp(lon);
    (
        r_lat,
        r_lon,
        format!("weather:v2:coords:{r_lat:.2},{r_lon:.2}"),
    )
}

async fn search_city_candidates(state: &AppState, raw_query: &str) -> Vec<WeatherCityCandidate> {
    let trimmed = raw_query.trim();
    if trimmed.is_empty() {
        return popular_builtin_cities();
    }

    let base = normalize_city_query(trimmed);
    let cache_key = format!("weather:v2:cities:{}", base.to_lowercase());
    let tiered = TieredCache::memory_only(state);
    tiered
        .get_or_load_mem(&cache_key, false, || async {
            let mut scored = match_builtin_cities(trimmed);

            // Open-Meteo GeoNames indexes some Chinese cities with "市" (e.g. 长沙市/大理市/丽江市)
            // and others without "市" (e.g. 杭州/成都/武汉). Query both variants in parallel for CJK inputs.
            let should_query_with_shi = contains_cjk(&base)
                && !base.ends_with('市')
                && !base.ends_with('区')
                && !base.ends_with('县');

            if should_query_with_shi {
                let with_shi = format!("{base}市");
                let (res_base, res_shi) = tokio::join!(
                    fetch_open_meteo_geocoding(&state.http_client, &base),
                    fetch_open_meteo_geocoding(&state.http_client, &with_shi),
                );
                scored.extend(res_base);
                scored.extend(res_shi);
            } else {
                let res = fetch_open_meteo_geocoding(&state.http_client, &base).await;
                scored.extend(res);
            }

            // Sort highest score first
            scored.sort_by_key(|a| std::cmp::Reverse(a.0));

            // Deduplicate entries pointing to roughly the same coordinates (~15km)
            let mut deduped: Vec<WeatherCityCandidate> = Vec::new();
            for (_, cand) in scored {
                let is_dup = deduped.iter().any(|existing| {
                    (existing.lat - cand.lat).abs() < 0.15 && (existing.lon - cand.lon).abs() < 0.15
                });
                if !is_dup {
                    deduped.push(cand);
                    if deduped.len() >= 8 {
                        break;
                    }
                }
            }

            if deduped.is_empty() {
                None
            } else {
                Some((deduped, CITY_SEARCH_CACHE_TTL_SECS))
            }
        })
        .await
        .unwrap_or_default()
}

pub(crate) async fn search_weather_cities(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    AppQuery(params): AppQuery<CitySearchQuery>,
) -> AppResult<Json<ApiResponse<WeatherCitiesResponse>>> {
    let q = params.q.unwrap_or_default();
    if !q.trim().is_empty() {
        let client_ip = extract_client_ip(
            &req_headers,
            conn.map(|Extension(ConnectInfo(a))| a),
            &state.config,
        );
        let rate_ip = normalize_rate_limit_ip(&client_ip);
        if !state
            .check_rate_limit(
                format!("weather_cities:{rate_ip}"),
                Duration::from_secs(60),
                WEATHER_CITY_SEARCH_RATE_LIMIT_PER_MIN,
            )
            .await
        {
            return Err(AppError::TooManyRequests(
                "城市搜索请求过于频繁，请稍后再试".to_string(),
            ));
        }
    }

    let items = search_city_candidates(&state, &q).await;
    Ok(ApiResponse::ok(WeatherCitiesResponse { items }))
}

async fn resolve_weather_location(
    state: &AppState,
    valid_coords: Option<(f64, f64)>,
    requested_city: Option<&str>,
) -> AppResult<(String, String, f64, f64)> {
    match valid_coords {
        Some((r_lat, r_lon)) => match requested_city {
            Some(c) => {
                let cleaned = clean_display_city_name(c);
                let country = find_nearest_builtin_city(r_lat, r_lon)
                    .map(|(_, country)| country)
                    .unwrap_or_else(|| "中国".to_string());
                Ok((cleaned, country, r_lat, r_lon))
            }
            None => {
                let (name, country) =
                    reverse_geocode_coords(&state.http_client, r_lat, r_lon).await;
                Ok((name, country, r_lat, r_lon))
            }
        },
        None => {
            let query_city = requested_city.unwrap_or("北京");
            let candidates = search_city_candidates(state, query_city).await;
            let Some(best) = candidates.into_iter().next() else {
                return Err(AppError::NotFound(format!(
                    "未找到城市「{query_city}」，请检查拼写或从候选列表中选择"
                )));
            };
            Ok((best.name, best.country, best.lat, best.lon))
        }
    }
}

pub(crate) async fn get_weather(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<WeatherQuery>,
) -> AppResult<Json<ApiResponse<WeatherResponse>>> {
    let client_ip = extract_client_ip(
        &req_headers,
        conn.map(|Extension(ConnectInfo(a))| a),
        &state.config,
    );
    let rate_ip = normalize_rate_limit_ip(&client_ip);

    match maybe_user.as_ref() {
        Some(user) => {
            if !state
                .check_rate_limit(
                    format!("weather_user:{}", user.user_id),
                    Duration::from_secs(60),
                    WEATHER_USER_RATE_LIMIT_PER_MIN,
                )
                .await
            {
                tracing::warn!(
                    event = "widgets.weather.user_rate_limited",
                    user_id = %user.user_id,
                    "Authenticated weather query rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "天气查询过于频繁，请稍后再试".to_string(),
                ));
            }
        }
        None => {
            if !state
                .check_rate_limit(
                    format!("weather_anon:{rate_ip}"),
                    Duration::from_secs(60),
                    WEATHER_ANON_RATE_LIMIT_PER_MIN,
                )
                .await
            {
                tracing::warn!(
                    event = "widgets.weather.rate_limited",
                    client_ip = %client_ip,
                    "Anonymous weather query rate limit exceeded (429)"
                );
                return Err(AppError::TooManyRequests(
                    "天气查询过于频繁，请稍后再试".to_string(),
                ));
            }
        }
    }

    if params.refresh.unwrap_or(false) {
        let refresh_subject = match maybe_user.as_ref() {
            Some(u) => format!("user:{}", u.user_id),
            None => format!("ip:{rate_ip}"),
        };
        if !state
            .check_rate_limit(
                format!("widget_refresh:weather:{refresh_subject}"),
                Duration::from_secs(60),
                WEATHER_FORCE_REFRESH_RATE_LIMIT_PER_MIN,
            )
            .await
        {
            tracing::warn!(
                event = "widgets.weather.force_refresh_rate_limited",
                subject = %refresh_subject,
                "Weather force refresh rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "天气强制刷新过于频繁，请稍后再试".to_string(),
            ));
        }
    }

    let valid_coords = match (params.lat, params.lon) {
        (Some(lat), Some(lon)) => {
            if !lat.is_finite()
                || !lon.is_finite()
                || !(-90.0..=90.0).contains(&lat)
                || !(-180.0..=180.0).contains(&lon)
            {
                return Err(AppError::BadRequest(
                    "经纬度参数超出合法范围（lat: [-90, 90], lon: [-180, 180]）".to_string(),
                ));
            }
            let (r_lat, r_lon, key) = build_weather_coords_cache_key(lat, lon);
            Some((r_lat, r_lon, key))
        }
        (None, None) => None,
        _ => {
            return Err(AppError::BadRequest(
                "经纬度参数 lat 与 lon 必须同时提供".to_string(),
            ));
        }
    };

    let requested_city = params
        .city
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect::<String>());

    let force_refresh = params.refresh.unwrap_or(false) && maybe_user.is_some();

    let cache_key = match valid_coords {
        Some((_, _, ref key)) => key.clone(),
        None => {
            let city_key =
                normalize_city_query(requested_city.as_deref().unwrap_or("北京")).to_lowercase();
            format!("weather:v2:city:{city_key}")
        }
    };

    let apply_requested_city_override = |mut resp: WeatherResponse| {
        if valid_coords.is_some() {
            if let Some(ref c) = requested_city {
                resp.city = clean_display_city_name(c);
            }
        }
        resp
    };

    let coords_pair = valid_coords.as_ref().map(|(lat, lon, _)| (*lat, *lon));
    let mut resolved_location: Option<(String, String, f64, f64)> = None;

    let tiered = TieredCache::new(&state);
    let cached_or_live = tiered
        .try_get_or_load_with(
            &cache_key,
            CacheLookupOptions {
                force_refresh,
                stale_if_error: true,
            },
            || async {
                let (city, country, lat, lon) =
                    resolve_weather_location(&state, coords_pair, requested_city.as_deref())
                        .await?;
                let live =
                    fetch_open_meteo_forecast(&state.http_client, &city, &country, lat, lon).await;
                resolved_location = Some((city, country, lat, lon));
                Ok::<_, AppError>(
                    live.map(|resp| (resp, WEATHER_CACHE_TTL_SECS, WEATHER_CACHE_TTL_SECS)),
                )
            },
        )
        .await?;

    let response = match cached_or_live {
        Some(resp) => resp,
        None => {
            let (city, country, lat, lon) = resolved_location.unwrap_or_else(|| {
                let fallback_city = requested_city
                    .as_deref()
                    .map(clean_display_city_name)
                    .unwrap_or_else(|| "北京".to_string());
                (fallback_city, "中国".to_string(), 39.9042, 116.4074)
            });
            build_fallback_weather(&city, &country, lat, lon)
        }
    };

    Ok(ApiResponse::ok(apply_requested_city_override(response)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_coords_round_to_2dp_and_coalesce_negative_zero() {
        let (_, _, k1) = build_weather_coords_cache_key(39.90421, 116.40741);
        let (_, _, k2) = build_weather_coords_cache_key(39.90119, 116.40991);
        assert_eq!(k1, "weather:v2:coords:39.90,116.41");
        assert_eq!(k1, k2);

        let (_, _, neg_zero) = build_weather_coords_cache_key(-0.001, -0.004);
        let (_, _, pos_zero) = build_weather_coords_cache_key(0.002, 0.001);
        assert_eq!(neg_zero, "weather:v2:coords:0.00,0.00");
        assert_eq!(neg_zero, pos_zero);
    }
}
