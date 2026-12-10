use std::time::Duration;

use chrono::{Duration as ChronoDuration, Utc};
use serde_json::Value;

use crate::{
    db,
    models::AppState,
    net_guard::{read_json_capped, DEFAULT_UPSTREAM_MAX_BYTES},
    utils::encode_uri_component,
};

use super::{
    cities::{
        clean_display_city_name, find_nearest_builtin_city, normalize_city_query,
        score_open_meteo_candidate,
    },
    WeatherCityCandidate, WeatherDailyItem, WeatherHourlyItem, WeatherResponse,
};

const WEATHER_TIMEOUT_SECS: u64 = 6;
const AIR_QUALITY_TIMEOUT_SECS: u64 = 2;
const REVERSE_GEO_TIMEOUT_SECS: u64 = 3;
const WEATHER_GEOCODING_SERVICE: &str = "weather:open_meteo_geocoding";
const WEATHER_REVERSE_GEO_SERVICE: &str = "weather:reverse_geo";
const WEATHER_FORECAST_SERVICE: &str = "weather:open_meteo_forecast";
const WEATHER_AIR_QUALITY_SERVICE: &str = "weather:open_meteo_air_quality";

pub(super) async fn fetch_open_meteo_geocoding(
    state: &AppState,
    term: &str,
) -> Vec<(i64, WeatherCityCandidate)> {
    if state.upstream_breaker.is_open(WEATHER_GEOCODING_SERVICE) {
        return Vec::new();
    }

    let url = format!(
        "https://geocoding-api.open-meteo.com/v1/search?name={}&count=10&language=zh&format=json",
        encode_uri_component(term)
    );

    let resp = match state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(WEATHER_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => {
            state
                .upstream_breaker
                .record_default_failure(WEATHER_GEOCODING_SERVICE);
            return Vec::new();
        }
    };

    let body: Value = match read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
        Ok(v) => v,
        Err(_) => {
            state
                .upstream_breaker
                .record_default_failure(WEATHER_GEOCODING_SERVICE);
            return Vec::new();
        }
    };
    state
        .upstream_breaker
        .record_success(WEATHER_GEOCODING_SERVICE);

    let Some(results) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let query_base = normalize_city_query(term);
    let mut out = Vec::new();
    for item in results {
        let (Some(lat), Some(lon)) = (
            item.get("latitude").and_then(|v| v.as_f64()),
            item.get("longitude").and_then(|v| v.as_f64()),
        ) else {
            continue;
        };

        let feature_code = item
            .get("feature_code")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        // Filter out non-populated geographic features (mountains, parks, islands, heliports)
        if !feature_code.is_empty()
            && !feature_code.starts_with("PPL")
            && !feature_code.starts_with("ADM")
        {
            continue;
        }

        let raw_name = item.get("name").and_then(|v| v.as_str()).unwrap_or(term);
        let name = clean_display_city_name(raw_name);
        let country_code = item
            .get("country_code")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let country = item
            .get("country")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(match country_code {
                "CN" => "中国",
                "HK" => "中国香港",
                "MO" => "中国澳门",
                "TW" => "中国台湾",
                _ => "未知",
            })
            .to_string();
        let admin1 = item
            .get("admin1")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        let population = item.get("population").and_then(|v| v.as_i64()).unwrap_or(0);

        let score = score_open_meteo_candidate(
            &query_base,
            raw_name,
            country_code,
            feature_code,
            population,
        );

        out.push((
            score,
            WeatherCityCandidate {
                name,
                admin1,
                country,
                lat,
                lon,
            },
        ));
    }

    out
}

pub(super) async fn reverse_geocode_coords(
    state: &AppState,
    lat: f64,
    lon: f64,
) -> (String, String) {
    if !state.upstream_breaker.is_open(WEATHER_REVERSE_GEO_SERVICE) {
        let url = format!(
            "https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat:.2}&longitude={lon:.2}&localityLanguage=zh"
        );
        match state
            .http_client
            .get(&url)
            .timeout(Duration::from_secs(REVERSE_GEO_TIMEOUT_SECS))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(body) = read_json_capped::<Value>(resp, DEFAULT_UPSTREAM_MAX_BYTES).await
                {
                    state
                        .upstream_breaker
                        .record_success(WEATHER_REVERSE_GEO_SERVICE);
                    let raw_city = body
                        .get("city")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            body.get("locality")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        })
                        .or_else(|| {
                            body.get("principalSubdivision")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        });

                    if let Some(city_name) = raw_city {
                        let country = body
                            .get("countryName")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or("中国")
                            .replace("中华人民共和国", "中国");
                        return (clean_display_city_name(city_name), country);
                    }
                } else {
                    state
                        .upstream_breaker
                        .record_default_failure(WEATHER_REVERSE_GEO_SERVICE);
                }
            }
            _ => {
                state
                    .upstream_breaker
                    .record_default_failure(WEATHER_REVERSE_GEO_SERVICE);
            }
        }
    }

    if let Some((name, country)) = find_nearest_builtin_city(lat, lon) {
        return (name, country);
    }

    ("当前位置".to_string(), "中国".to_string())
}

/// Map US AQI integer value to concise Chinese air-quality level label.
pub fn map_us_aqi_label(aqi: i64) -> &'static str {
    match aqi {
        i64::MIN..=50 => "优",
        51..=100 => "良",
        101..=150 => "轻度污染",
        151..=200 => "中度污染",
        201..=300 => "重度污染",
        _ => "严重污染",
    }
}

fn json_opt_i64(val: &Value) -> Option<i64> {
    val.as_i64().or_else(|| {
        val.as_f64()
            .filter(|f| f.is_finite())
            .map(|f| f.round() as i64)
    })
}

fn json_opt_finite_f64(val: &Value) -> Option<f64> {
    val.as_f64().filter(|f| f.is_finite())
}

async fn fetch_open_meteo_forecast_body(state: &AppState, lat: f64, lon: f64) -> Option<Value> {
    if state.upstream_breaker.is_open(WEATHER_FORECAST_SERVICE) {
        return None;
    }

    let url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat:.2}&longitude={lon:.2}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,wind_direction_10m,pressure_msl,visibility,precipitation,is_day,uv_index&hourly=temperature_2m,weather_code,precipitation_probability&daily=temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,precipitation_probability_max,uv_index_max&timezone=auto&forecast_days=5"
    );

    let resp = match state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(WEATHER_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => {
            state
                .upstream_breaker
                .record_default_failure(WEATHER_FORECAST_SERVICE);
            return None;
        }
    };

    let body: Value = match read_json_capped(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
        Ok(v) => v,
        Err(_) => {
            state
                .upstream_breaker
                .record_default_failure(WEATHER_FORECAST_SERVICE);
            return None;
        }
    };
    state
        .upstream_breaker
        .record_success(WEATHER_FORECAST_SERVICE);
    Some(body)
}

async fn fetch_open_meteo_air_quality(
    state: &AppState,
    lat: f64,
    lon: f64,
) -> Option<(i64, String)> {
    if state.upstream_breaker.is_open(WEATHER_AIR_QUALITY_SERVICE) {
        return None;
    }

    let url = format!(
        "https://air-quality-api.open-meteo.com/v1/air-quality?latitude={lat:.2}&longitude={lon:.2}&current=us_aqi&timezone=auto"
    );

    let fut = async {
        let resp = state
            .http_client
            .get(&url)
            .timeout(Duration::from_secs(AIR_QUALITY_TIMEOUT_SECS))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        read_json_capped::<Value>(resp, DEFAULT_UPSTREAM_MAX_BYTES)
            .await
            .ok()
    };

    let body = match tokio::time::timeout(Duration::from_secs(AIR_QUALITY_TIMEOUT_SECS), fut).await
    {
        Ok(Some(v)) => v,
        _ => {
            state
                .upstream_breaker
                .record_default_failure(WEATHER_AIR_QUALITY_SERVICE);
            return None;
        }
    };

    state
        .upstream_breaker
        .record_success(WEATHER_AIR_QUALITY_SERVICE);

    let aqi = body
        .get("current")
        .and_then(|c| c.get("us_aqi"))
        .and_then(json_opt_i64)
        .filter(|&v| v >= 0)?;

    Some((aqi, map_us_aqi_label(aqi).to_string()))
}

/// Parse an Open-Meteo Forecast JSON payload (plus optional AQI tuple) into [`WeatherResponse`].
pub fn parse_open_meteo_forecast_payload(
    body: &Value,
    city: &str,
    country: &str,
    lat: f64,
    lon: f64,
    aqi_info: Option<(i64, String)>,
) -> Option<WeatherResponse> {
    let current = body.get("current")?;

    let temperature = current.get("temperature_2m")?.as_f64()?;
    let feels_like = current
        .get("apparent_temperature")
        .and_then(|v| v.as_f64())
        .unwrap_or(temperature);
    let humidity = current
        .get("relative_humidity_2m")
        .and_then(json_opt_i64)
        .unwrap_or(50);
    let wind_speed = current
        .get("wind_speed_10m")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let wind_direction = current
        .get("wind_direction_10m")
        .and_then(json_opt_i64)
        .map(|deg| deg.rem_euclid(360));
    let pressure = current
        .get("pressure_msl")
        .or_else(|| current.get("surface_pressure"))
        .and_then(json_opt_finite_f64)
        .filter(|&p| p > 0.0)
        .map(|p| (p * 10.0).round() / 10.0);
    let visibility = current
        .get("visibility")
        .and_then(json_opt_finite_f64)
        .filter(|&m| m >= 0.0)
        .map(|m| ((m / 1000.0) * 10.0).round() / 10.0);
    let precipitation = current
        .get("precipitation")
        .and_then(json_opt_finite_f64)
        .map(|mm| (mm.max(0.0) * 10.0).round() / 10.0);
    let is_day = current
        .get("is_day")
        .and_then(|v| v.as_bool().or_else(|| json_opt_i64(v).map(|n| n != 0)));
    let weather_code = current
        .get("weather_code")
        .and_then(json_opt_i64)
        .unwrap_or(0);
    let uv_index = current.get("uv_index").and_then(json_opt_finite_f64);

    let (condition_text, icon) = map_wmo_code(weather_code);

    // Parse up to 12 bi-hourly points over the next 24 hours starting from the current local hour.
    let hourly = body.get("hourly").and_then(|hourly_obj| {
        let times = hourly_obj.get("time").and_then(|v| v.as_array())?;
        let temps = hourly_obj
            .get("temperature_2m")
            .and_then(|v| v.as_array())?;
        let codes = hourly_obj.get("weather_code").and_then(|v| v.as_array())?;
        let precips = hourly_obj
            .get("precipitation_probability")
            .and_then(|v| v.as_array());

        let current_hour_prefix = current
            .get("time")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| s.len() >= 13)
            .map(|s| format!("{}:00", &s[..13]));

        let start_idx = current_hour_prefix
            .as_deref()
            .and_then(|target| {
                times
                    .iter()
                    .position(|t| t.as_str().is_some_and(|s| s >= target))
            })
            .unwrap_or(0);

        let mut items = Vec::with_capacity(12);
        for idx in (start_idx..times.len()).step_by(2).take(12) {
            if let (Some(time), Some(temp), Some(code)) = (
                times.get(idx).and_then(|v| v.as_str()),
                temps.get(idx).and_then(json_opt_finite_f64),
                codes.get(idx).and_then(json_opt_i64),
            ) {
                let precip_prob = precips
                    .and_then(|arr| arr.get(idx))
                    .and_then(json_opt_i64)
                    .map(|p| p.clamp(0, 100));
                items.push(WeatherHourlyItem {
                    time: time.to_string(),
                    temperature: temp,
                    weather_code: code,
                    precip_prob,
                });
            }
        }

        if items.is_empty() {
            None
        } else {
            Some(items)
        }
    });

    let mut daily_items = Vec::new();
    if let Some(daily) = body.get("daily") {
        let times = daily.get("time").and_then(|v| v.as_array());
        let maxes = daily.get("temperature_2m_max").and_then(|v| v.as_array());
        let mins = daily.get("temperature_2m_min").and_then(|v| v.as_array());
        let codes = daily.get("weather_code").and_then(|v| v.as_array());
        let sunrises = daily.get("sunrise").and_then(|v| v.as_array());
        let sunsets = daily.get("sunset").and_then(|v| v.as_array());
        let precip_probs = daily
            .get("precipitation_probability_max")
            .and_then(|v| v.as_array());
        let uv_maxes = daily.get("uv_index_max").and_then(|v| v.as_array());

        if let (Some(times), Some(maxes), Some(mins), Some(codes)) = (times, maxes, mins, codes) {
            for idx in 0..times.len() {
                if let (Some(date), Some(tmax), Some(tmin), Some(code)) = (
                    times.get(idx).and_then(|v| v.as_str()),
                    maxes.get(idx).and_then(json_opt_finite_f64),
                    mins.get(idx).and_then(json_opt_finite_f64),
                    codes.get(idx).and_then(json_opt_i64),
                ) {
                    let (cond, _) = map_wmo_code(code);
                    let sunrise = sunrises
                        .and_then(|arr| arr.get(idx))
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    let sunset = sunsets
                        .and_then(|arr| arr.get(idx))
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    let precip_prob = precip_probs
                        .and_then(|arr| arr.get(idx))
                        .and_then(json_opt_i64)
                        .map(|p| p.clamp(0, 100));
                    let uv_index_max = uv_maxes
                        .and_then(|arr| arr.get(idx))
                        .and_then(json_opt_finite_f64);
                    daily_items.push(WeatherDailyItem {
                        date: date.to_string(),
                        temp_max: tmax,
                        temp_min: tmin,
                        weather_code: code,
                        condition_text: cond.to_string(),
                        sunrise,
                        sunset,
                        precip_prob,
                        uv_index_max,
                    });
                }
            }
        }
    }

    let (aqi, aqi_label) = match aqi_info {
        Some((val, label)) => (Some(val), Some(label)),
        None => (None, None),
    };

    Some(WeatherResponse {
        city: city.to_string(),
        country: country.to_string(),
        lat,
        lon,
        temperature,
        feels_like,
        humidity,
        wind_speed,
        wind_direction,
        pressure,
        visibility,
        precipitation,
        is_day,
        weather_code,
        condition_text: condition_text.to_string(),
        icon: icon.to_string(),
        uv_index,
        aqi,
        aqi_label,
        hourly,
        daily: daily_items,
        updated_at: db::utc_now_rfc3339(),
        is_fallback: false,
    })
}

pub(super) async fn fetch_open_meteo_forecast(
    state: &AppState,
    city: &str,
    country: &str,
    lat: f64,
    lon: f64,
) -> Option<WeatherResponse> {
    let (forecast_body, aqi_info) = tokio::join!(
        fetch_open_meteo_forecast_body(state, lat, lon),
        fetch_open_meteo_air_quality(state, lat, lon),
    );
    let body = forecast_body?;
    parse_open_meteo_forecast_payload(&body, city, country, lat, lon, aqi_info)
}

pub(crate) fn build_fallback_weather(
    city: &str,
    country: &str,
    lat: f64,
    lon: f64,
) -> WeatherResponse {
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
            let sunrise = Some(format!("{date}T06:30"));
            let sunset = Some(format!("{date}T18:15"));
            WeatherDailyItem {
                date,
                temp_max: tmax,
                temp_min: tmin,
                weather_code: code,
                condition_text: cond.to_string(),
                sunrise,
                sunset,
                precip_prob: None,
                uv_index_max: None,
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
        wind_direction: Some(135),
        pressure: Some(1013.2),
        visibility: Some(18.0),
        precipitation: Some(0.0),
        is_day: Some(true),
        weather_code: 1,
        condition_text: "晴间多云".to_string(),
        icon: "partly-cloudy".to_string(),
        uv_index: None,
        aqi: None,
        aqi_label: None,
        hourly: None,
        daily,
        updated_at: db::utc_now_rfc3339(),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weather_daily_item_is_backward_compatible_with_cached_entries_without_sunrise() {
        let old_cached = serde_json::json!({
            "date": "2026-12-07",
            "tempMax": 15.0,
            "tempMin": 4.0,
            "weatherCode": 1,
            "conditionText": "晴间多云"
        });
        let item: WeatherDailyItem = serde_json::from_value(old_cached).unwrap();
        assert!(item.sunrise.is_none());
        assert!(item.sunset.is_none());

        let fallback = build_fallback_weather("北京", "中国", 39.9, 116.4);
        assert_eq!(fallback.daily.len(), 5);
        assert!(fallback.daily[0]
            .sunrise
            .as_deref()
            .unwrap()
            .contains("T06:30"));
        assert!(fallback.daily[0]
            .sunset
            .as_deref()
            .unwrap()
            .contains("T18:15"));
        assert_eq!(fallback.wind_direction, Some(135));
        assert_eq!(fallback.pressure, Some(1013.2));
        assert_eq!(fallback.visibility, Some(18.0));
        assert_eq!(fallback.precipitation, Some(0.0));
        assert_eq!(fallback.is_day, Some(true));
    }

    #[test]
    fn parse_open_meteo_payload_extracts_extended_meteorology_fields_and_keeps_cache_compat() {
        let legacy_resp = serde_json::json!({
            "city": "上海",
            "country": "中国",
            "lat": 31.23,
            "lon": 121.47,
            "temperature": 22.4,
            "feelsLike": 21.8,
            "humidity": 60,
            "windSpeed": 12.5,
            "weatherCode": 0,
            "conditionText": "晴",
            "icon": "clear",
            "daily": [],
            "updatedAt": "2026-12-10T02:00:00Z",
            "isFallback": false
        });
        let cached: WeatherResponse = serde_json::from_value(legacy_resp).unwrap();
        assert!(cached.wind_direction.is_none());
        assert!(cached.pressure.is_none());
        assert!(cached.visibility.is_none());
        assert!(cached.precipitation.is_none());
        assert!(cached.is_day.is_none());

        let payload = serde_json::json!({
            "current": {
                "time": "2026-12-10T10:00",
                "temperature_2m": 18.6,
                "apparent_temperature": 17.9,
                "relative_humidity_2m": 64,
                "wind_speed_10m": 14.2,
                "wind_direction_10m": 405,
                "pressure_msl": 1016.44,
                "visibility": 16540.0,
                "precipitation": 1.26,
                "is_day": 0,
                "weather_code": 61,
                "uv_index": 2.4
            },
            "daily": {
                "time": ["2026-12-10"],
                "temperature_2m_max": [20.0],
                "temperature_2m_min": [12.0],
                "weather_code": [61]
            }
        });
        let parsed = parse_open_meteo_forecast_payload(
            &payload,
            "上海",
            "中国",
            31.23,
            121.47,
            Some((48, "优".to_string())),
        )
        .expect("payload should parse");
        assert_eq!(parsed.wind_direction, Some(45));
        assert_eq!(parsed.pressure, Some(1016.4));
        assert_eq!(parsed.visibility, Some(16.5));
        assert_eq!(parsed.precipitation, Some(1.3));
        assert_eq!(parsed.is_day, Some(false));
    }
}
