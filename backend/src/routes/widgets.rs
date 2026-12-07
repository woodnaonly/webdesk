use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    db,
    error::AppResult,
    models::{ApiResponse, AppState},
    routes::search::urlencoding_encode,
};

const WEATHER_CACHE_TTL_SECS: i64 = 30 * 60;
const WEATHER_TIMEOUT_SECS: u64 = 5;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/widgets/weather", get(get_weather))
}

#[derive(Debug, Deserialize)]
struct WeatherQuery {
    #[serde(default)]
    city: Option<String>,
    #[serde(default)]
    lat: Option<f64>,
    #[serde(default)]
    lon: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherDailyItem {
    pub date: String,
    pub temp_max: f64,
    pub temp_min: f64,
    pub weather_code: i64,
    pub condition_text: String,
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

async fn get_weather(
    State(state): State<Arc<AppState>>,
    Query(params): Query<WeatherQuery>,
) -> AppResult<Json<ApiResponse<WeatherResponse>>> {
    let valid_coords = match (params.lat, params.lon) {
        (Some(lat), Some(lon))
            if lat.is_finite()
                && lon.is_finite()
                && (-90.0..=90.0).contains(&lat)
                && (-180.0..=180.0).contains(&lon) =>
        {
            Some((lat, lon))
        }
        _ => None,
    };

    let requested_city = params
        .city
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let cache_key = match valid_coords {
        Some((lat, lon)) => format!("weather:coords:{lat:.2},{lon:.2}"),
        None => {
            let city_key = requested_city
                .as_deref()
                .unwrap_or("北京")
                .to_lowercase();
            format!("weather:city:{city_key}")
        }
    };

    if let Some(val) = state.mem_cache_get(&cache_key).await {
        if let Ok(resp) = serde_json::from_value::<WeatherResponse>(val) {
            return Ok(ApiResponse::ok(resp));
        }
    }
    if let Some(raw) = db::cache_get(&state.db, &cache_key).await {
        if let Ok(resp) = serde_json::from_str::<WeatherResponse>(&raw) {
            if let Ok(val) = serde_json::to_value(&resp) {
                state.mem_cache_set(cache_key, val, WEATHER_CACHE_TTL_SECS).await;
            }
            return Ok(ApiResponse::ok(resp));
        }
    }

    let (city, country, lat, lon) = match valid_coords {
        Some((lat, lon)) => (
            requested_city.unwrap_or_else(|| "当前位置".to_string()),
            "中国".to_string(),
            lat,
            lon,
        ),
        None => {
            let query_city = requested_city.unwrap_or_else(|| "北京".to_string());
            resolve_city_location(&state.http_client, &query_city).await
        }
    };

    let response = match fetch_open_meteo_forecast(&state.http_client, &city, &country, lat, lon)
        .await
    {
        Some(live) => {
            if let Ok(raw) = serde_json::to_string(&live) {
                let _ = db::cache_set(&state.db, &cache_key, &raw, WEATHER_CACHE_TTL_SECS).await;
            }
            if let Ok(val) = serde_json::to_value(&live) {
                state.mem_cache_set(cache_key, val, WEATHER_CACHE_TTL_SECS).await;
            }
            live
        }
        None => build_fallback_weather(&city, &country, lat, lon),
    };

    Ok(ApiResponse::ok(response))
}

async fn resolve_city_location(
    client: &reqwest::Client,
    city: &str,
) -> (String, String, f64, f64) {
    let url = format!(
        "https://geocoding-api.open-meteo.com/v1/search?name={}&count=1&language=zh&format=json",
        urlencoding_encode(city)
    );

    if let Ok(resp) = client
        .get(&url)
        .timeout(Duration::from_secs(WEATHER_TIMEOUT_SECS))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<Value>().await {
                if let Some(first) = body
                    .get("results")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                {
                    if let (Some(lat), Some(lon)) = (
                        first.get("latitude").and_then(|v| v.as_f64()),
                        first.get("longitude").and_then(|v| v.as_f64()),
                    ) {
                        let resolved_name = first
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or(city)
                            .to_string();
                        let country = first
                            .get("country")
                            .and_then(|v| v.as_str())
                            .unwrap_or("中国")
                            .to_string();
                        return (resolved_name, country, lat, lon);
                    }
                }
            }
        }
    }

    builtin_city_coords(city)
}

fn builtin_city_coords(city: &str) -> (String, String, f64, f64) {
    let normalized = city.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "上海" | "shanghai" => ("上海".into(), "中国".into(), 31.2304, 121.4737),
        "广州" | "guangzhou" => ("广州".into(), "中国".into(), 23.1291, 113.2644),
        "深圳" | "shenzhen" => ("深圳".into(), "中国".into(), 22.5431, 114.0579),
        "杭州" | "hangzhou" => ("杭州".into(), "中国".into(), 30.2741, 120.1551),
        "成都" | "chengdu" => ("成都".into(), "中国".into(), 30.5728, 104.0668),
        "南京" | "nanjing" => ("南京".into(), "中国".into(), 32.0603, 118.7969),
        "武汉" | "wuhan" => ("武汉".into(), "中国".into(), 30.5928, 114.3055),
        "西安" | "xian" | "xi'an" => ("西安".into(), "中国".into(), 34.3416, 108.9398),
        "重庆" | "chongqing" => ("重庆".into(), "中国".into(), 29.4316, 106.9123),
        "苏州" | "suzhou" => ("苏州".into(), "中国".into(), 31.2989, 120.5853),
        "天津" | "tianjin" => ("天津".into(), "中国".into(), 39.0842, 117.2009),
        "香港" | "hong kong" => ("香港".into(), "中国".into(), 22.3193, 114.1694),
        "台北" | "taipei" => ("台北".into(), "中国".into(), 25.0330, 121.5654),
        _ => (city.to_string(), "中国".into(), 39.9042, 116.4074),
    }
}

async fn fetch_open_meteo_forecast(
    client: &reqwest::Client,
    city: &str,
    country: &str,
    lat: f64,
    lon: f64,
) -> Option<WeatherResponse> {
    let url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=auto&forecast_days=5"
    );

    let resp = client
        .get(&url)
        .timeout(Duration::from_secs(WEATHER_TIMEOUT_SECS))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }

    let body: Value = resp.json().await.ok()?;
    let current = body.get("current")?;

    let temperature = current.get("temperature_2m")?.as_f64()?;
    let feels_like = current
        .get("apparent_temperature")
        .and_then(|v| v.as_f64())
        .unwrap_or(temperature);
    let humidity = current
        .get("relative_humidity_2m")
        .and_then(|v| v.as_i64())
        .unwrap_or(50);
    let wind_speed = current
        .get("wind_speed_10m")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let weather_code = current
        .get("weather_code")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let (condition_text, icon) = map_wmo_code(weather_code);

    let mut daily_items = Vec::new();
    if let Some(daily) = body.get("daily") {
        let times = daily.get("time").and_then(|v| v.as_array());
        let maxes = daily.get("temperature_2m_max").and_then(|v| v.as_array());
        let mins = daily.get("temperature_2m_min").and_then(|v| v.as_array());
        let codes = daily.get("weather_code").and_then(|v| v.as_array());

        if let (Some(times), Some(maxes), Some(mins), Some(codes)) = (times, maxes, mins, codes) {
            for idx in 0..times.len() {
                if let (Some(date), Some(tmax), Some(tmin), Some(code)) = (
                    times.get(idx).and_then(|v| v.as_str()),
                    maxes.get(idx).and_then(|v| v.as_f64()),
                    mins.get(idx).and_then(|v| v.as_f64()),
                    codes.get(idx).and_then(|v| v.as_i64()),
                ) {
                    let (cond, _) = map_wmo_code(code);
                    daily_items.push(WeatherDailyItem {
                        date: date.to_string(),
                        temp_max: tmax,
                        temp_min: tmin,
                        weather_code: code,
                        condition_text: cond.to_string(),
                    });
                }
            }
        }
    }

    Some(WeatherResponse {
        city: city.to_string(),
        country: country.to_string(),
        lat,
        lon,
        temperature,
        feels_like,
        humidity,
        wind_speed,
        weather_code,
        condition_text: condition_text.to_string(),
        icon: icon.to_string(),
        daily: daily_items,
        updated_at: Utc::now().to_rfc3339(),
        is_fallback: false,
    })
}

fn build_fallback_weather(city: &str, country: &str, lat: f64, lon: f64) -> WeatherResponse {
    let today = Utc::now().date_naive();
    let daily = (0..5)
        .map(|offset| {
            let date = (today + ChronoDuration::days(offset))
                .format("%Y-%m-%d")
                .to_string();
            let (code, tmax, tmin) = match offset {
                0 => (1, 22.0, 13.0),
                1 => (0, 24.0, 14.0),
                2 => (2, 21.0, 12.0),
                3 => (3, 19.0, 11.0),
                _ => (1, 23.0, 13.0),
            };
            let (cond, _) = map_wmo_code(code);
            WeatherDailyItem {
                date,
                temp_max: tmax,
                temp_min: tmin,
                weather_code: code,
                condition_text: cond.to_string(),
            }
        })
        .collect();

    WeatherResponse {
        city: city.to_string(),
        country: country.to_string(),
        lat,
        lon,
        temperature: 20.0,
        feels_like: 19.5,
        humidity: 48,
        wind_speed: 8.5,
        weather_code: 1,
        condition_text: "晴间多云".to_string(),
        icon: "partly-cloudy".to_string(),
        daily,
        updated_at: Utc::now().to_rfc3339(),
        is_fallback: true,
    }
}

pub fn map_wmo_code(code: i64) -> (&'static str, &'static str) {
    match code {
        0 => ("晴", "clear"),
        1 => ("晴间多云", "partly-cloudy"),
        2 => ("多云", "partly-cloudy"),
        3 => ("阴", "cloudy"),
        45 | 48 => ("雾", "fog"),
        51 | 53 | 55 => ("毛毛雨", "drizzle"),
        56 | 57 => ("冻毛毛雨", "sleet"),
        61 => ("小雨", "rain"),
        63 => ("中雨", "rain"),
        65 => ("大雨", "heavy-rain"),
        66 | 67 => ("冻雨", "sleet"),
        71 => ("小雪", "snow"),
        73 => ("中雪", "snow"),
        75 => ("大雪", "heavy-snow"),
        77 => ("雪粒", "snow"),
        80 => ("小阵雨", "rain"),
        81 => ("阵雨", "rain"),
        82 => ("强阵雨", "heavy-rain"),
        85 | 86 => ("阵雪", "snow"),
        95 => ("雷阵雨", "thunderstorm"),
        96 | 99 => ("雷阵雨伴冰雹", "thunderstorm"),
        _ => ("多云", "cloudy"),
    }
}
