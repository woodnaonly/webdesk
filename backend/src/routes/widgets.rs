use std::{sync::Arc, time::Duration};

use axum::{
    extract::State,
    routing::get,
    Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    config::is_loopback_host,
    db,
    error::{AppError, AppQuery, AppResult},
    models::{ApiResponse, AppState},
    net_guard,
    utils::{contains_cjk, encode_uri_component},
};

const WEATHER_CACHE_TTL_SECS: i64 = 30 * 60;
const CITY_SEARCH_CACHE_TTL_SECS: i64 = 24 * 60 * 60;
const WEATHER_TIMEOUT_SECS: u64 = 6;
const REVERSE_GEO_TIMEOUT_SECS: u64 = 3;

const HOT_MEM_CACHE_TTL_SECS: i64 = 15 * 60;
const HOT_DB_CACHE_TTL_SECS: i64 = 30 * 60;
const HOT_TIMEOUT_SECS: u64 = 6;
const HOT_MAX_ITEMS: usize = 30;
const HOT_BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const QUOTE_MEM_CACHE_TTL_SECS: i64 = 2 * 60;
const QUOTE_TIMEOUT_SECS: u64 = 3;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/widgets/weather", get(get_weather))
        .route("/widgets/weather/cities", get(search_weather_cities))
        .route("/widgets/hot", get(get_hot_list))
        .route("/widgets/quote", get(get_daily_quote))
}

#[derive(Debug, Deserialize)]
struct WeatherQuery {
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
struct CitySearchQuery {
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

struct BuiltinCity {
    name: &'static str,
    aliases: &'static [&'static str],
    admin1: &'static str,
    country: &'static str,
    lat: f64,
    lon: f64,
    popular: bool,
}

const BUILTIN_CITIES: &[BuiltinCity] = &[
    // Popular curated cities (first 12 shown by default)
    BuiltinCity { name: "北京", aliases: &["beijing", "peking"], admin1: "北京市", country: "中国", lat: 39.9042, lon: 116.4074, popular: true },
    BuiltinCity { name: "上海", aliases: &["shanghai"], admin1: "上海市", country: "中国", lat: 31.2304, lon: 121.4737, popular: true },
    BuiltinCity { name: "广州", aliases: &["guangzhou", "canton"], admin1: "广东省", country: "中国", lat: 23.1291, lon: 113.2644, popular: true },
    BuiltinCity { name: "深圳", aliases: &["shenzhen"], admin1: "广东省", country: "中国", lat: 22.5431, lon: 114.0579, popular: true },
    BuiltinCity { name: "杭州", aliases: &["hangzhou"], admin1: "浙江省", country: "中国", lat: 30.2741, lon: 120.1551, popular: true },
    BuiltinCity { name: "成都", aliases: &["chengdu"], admin1: "四川省", country: "中国", lat: 30.5728, lon: 104.0668, popular: true },
    BuiltinCity { name: "武汉", aliases: &["wuhan"], admin1: "湖北省", country: "中国", lat: 30.5928, lon: 114.3055, popular: true },
    BuiltinCity { name: "西安", aliases: &["xian", "xi'an"], admin1: "陕西省", country: "中国", lat: 34.3416, lon: 108.9398, popular: true },
    BuiltinCity { name: "南京", aliases: &["nanjing"], admin1: "江苏省", country: "中国", lat: 32.0603, lon: 118.7969, popular: true },
    BuiltinCity { name: "苏州", aliases: &["suzhou"], admin1: "江苏省", country: "中国", lat: 31.2989, lon: 120.5853, popular: true },
    BuiltinCity { name: "长沙", aliases: &["changsha"], admin1: "湖南省", country: "中国", lat: 28.2282, lon: 112.9388, popular: true },
    BuiltinCity { name: "重庆", aliases: &["chongqing"], admin1: "重庆市", country: "中国", lat: 29.5630, lon: 106.5516, popular: true },

    // Other major Chinese cities & tourist hubs
    BuiltinCity { name: "天津", aliases: &["tianjin"], admin1: "天津市", country: "中国", lat: 39.0842, lon: 117.2009, popular: false },
    BuiltinCity { name: "郑州", aliases: &["zhengzhou"], admin1: "河南省", country: "中国", lat: 34.7466, lon: 113.6253, popular: false },
    BuiltinCity { name: "青岛", aliases: &["qingdao"], admin1: "山东省", country: "中国", lat: 36.0671, lon: 120.3826, popular: false },
    BuiltinCity { name: "济南", aliases: &["jinan"], admin1: "山东省", country: "中国", lat: 36.6512, lon: 117.1201, popular: false },
    BuiltinCity { name: "厦门", aliases: &["xiamen"], admin1: "福建省", country: "中国", lat: 24.4798, lon: 118.0894, popular: false },
    BuiltinCity { name: "福州", aliases: &["fuzhou"], admin1: "福建省", country: "中国", lat: 26.0745, lon: 119.2965, popular: false },
    BuiltinCity { name: "宁波", aliases: &["ningbo"], admin1: "浙江省", country: "中国", lat: 29.8683, lon: 121.5440, popular: false },
    BuiltinCity { name: "温州", aliases: &["wenzhou"], admin1: "浙江省", country: "中国", lat: 27.9938, lon: 120.6994, popular: false },
    BuiltinCity { name: "合肥", aliases: &["hefei"], admin1: "安徽省", country: "中国", lat: 31.8206, lon: 117.2272, popular: false },
    BuiltinCity { name: "南昌", aliases: &["nanchang"], admin1: "江西省", country: "中国", lat: 28.6820, lon: 115.8579, popular: false },
    BuiltinCity { name: "沈阳", aliases: &["shenyang"], admin1: "辽宁省", country: "中国", lat: 41.8057, lon: 123.4315, popular: false },
    BuiltinCity { name: "大连", aliases: &["dalian"], admin1: "辽宁省", country: "中国", lat: 38.9140, lon: 121.6147, popular: false },
    BuiltinCity { name: "长春", aliases: &["changchun"], admin1: "吉林省", country: "中国", lat: 43.8171, lon: 125.3235, popular: false },
    BuiltinCity { name: "哈尔滨", aliases: &["harbin", "haerbin"], admin1: "黑龙江省", country: "中国", lat: 45.8038, lon: 126.5349, popular: false },
    BuiltinCity { name: "石家庄", aliases: &["shijiazhuang"], admin1: "河北省", country: "中国", lat: 38.0428, lon: 114.5149, popular: false },
    BuiltinCity { name: "太原", aliases: &["taiyuan"], admin1: "山西省", country: "中国", lat: 37.8706, lon: 112.5489, popular: false },
    BuiltinCity { name: "呼和浩特", aliases: &["hohhot", "huhehaote"], admin1: "内蒙古", country: "中国", lat: 40.8426, lon: 111.7492, popular: false },
    BuiltinCity { name: "昆明", aliases: &["kunming"], admin1: "云南省", country: "中国", lat: 24.8801, lon: 102.8329, popular: false },
    BuiltinCity { name: "大理", aliases: &["dali"], admin1: "云南省", country: "中国", lat: 25.6065, lon: 100.2676, popular: false },
    BuiltinCity { name: "丽江", aliases: &["lijiang"], admin1: "云南省", country: "中国", lat: 26.8550, lon: 100.2277, popular: false },
    BuiltinCity { name: "贵阳", aliases: &["guiyang"], admin1: "贵州省", country: "中国", lat: 26.6470, lon: 106.6302, popular: false },
    BuiltinCity { name: "南宁", aliases: &["nanning"], admin1: "广西", country: "中国", lat: 22.8170, lon: 108.3665, popular: false },
    BuiltinCity { name: "桂林", aliases: &["guilin"], admin1: "广西", country: "中国", lat: 25.2736, lon: 110.2900, popular: false },
    BuiltinCity { name: "海口", aliases: &["haikou"], admin1: "海南省", country: "中国", lat: 20.0440, lon: 110.1999, popular: false },
    BuiltinCity { name: "三亚", aliases: &["sanya"], admin1: "海南省", country: "中国", lat: 18.2528, lon: 109.5119, popular: false },
    BuiltinCity { name: "兰州", aliases: &["lanzhou"], admin1: "甘肃省", country: "中国", lat: 36.0611, lon: 103.8343, popular: false },
    BuiltinCity { name: "西宁", aliases: &["xining"], admin1: "青海省", country: "中国", lat: 36.6171, lon: 101.7782, popular: false },
    BuiltinCity { name: "银川", aliases: &["yinchuan"], admin1: "宁夏", country: "中国", lat: 38.4872, lon: 106.2309, popular: false },
    BuiltinCity { name: "乌鲁木齐", aliases: &["urumqi", "wulumuqi"], admin1: "新疆", country: "中国", lat: 43.8256, lon: 87.6168, popular: false },
    BuiltinCity { name: "拉萨", aliases: &["lhasa", "lasa"], admin1: "西藏", country: "中国", lat: 29.6500, lon: 91.1000, popular: false },
    BuiltinCity { name: "无锡", aliases: &["wuxi"], admin1: "江苏省", country: "中国", lat: 31.4912, lon: 120.3119, popular: false },
    BuiltinCity { name: "常州", aliases: &["changzhou"], admin1: "江苏省", country: "中国", lat: 31.8112, lon: 119.9741, popular: false },
    BuiltinCity { name: "佛山", aliases: &["foshan"], admin1: "广东省", country: "中国", lat: 23.0215, lon: 113.1214, popular: false },
    BuiltinCity { name: "东莞", aliases: &["dongguan"], admin1: "广东省", country: "中国", lat: 23.0207, lon: 113.7518, popular: false },
    BuiltinCity { name: "珠海", aliases: &["zhuhai"], admin1: "广东省", country: "中国", lat: 22.2710, lon: 113.5767, popular: false },
    BuiltinCity { name: "泉州", aliases: &["quanzhou"], admin1: "福建省", country: "中国", lat: 24.8741, lon: 118.6757, popular: false },
    BuiltinCity { name: "烟台", aliases: &["yantai"], admin1: "山东省", country: "中国", lat: 37.4638, lon: 121.4479, popular: false },
    BuiltinCity { name: "张家界", aliases: &["zhangjiajie"], admin1: "湖南省", country: "中国", lat: 29.1171, lon: 110.4792, popular: false },
    BuiltinCity { name: "香港", aliases: &["hong kong", "hongkong", "hk"], admin1: "香港", country: "中国", lat: 22.3193, lon: 114.1694, popular: false },
    BuiltinCity { name: "澳门", aliases: &["macau", "macao"], admin1: "澳门", country: "中国", lat: 22.1987, lon: 113.5439, popular: false },
    BuiltinCity { name: "台北", aliases: &["taipei", "臺北"], admin1: "台湾", country: "中国", lat: 25.0330, lon: 121.5654, popular: false },
    BuiltinCity { name: "高雄", aliases: &["kaohsiung"], admin1: "台湾", country: "中国", lat: 22.6273, lon: 120.3014, popular: false },

    // Major international cities
    BuiltinCity { name: "东京", aliases: &["tokyo", "東京"], admin1: "东京都", country: "日本", lat: 35.6895, lon: 139.6917, popular: false },
    BuiltinCity { name: "大阪", aliases: &["osaka"], admin1: "大阪府", country: "日本", lat: 34.6937, lon: 135.5023, popular: false },
    BuiltinCity { name: "首尔", aliases: &["seoul"], admin1: "首尔", country: "韩国", lat: 37.5665, lon: 126.9780, popular: false },
    BuiltinCity { name: "新加坡", aliases: &["singapore"], admin1: "新加坡", country: "新加坡", lat: 1.3521, lon: 103.8198, popular: false },
    BuiltinCity { name: "曼谷", aliases: &["bangkok"], admin1: "曼谷", country: "泰国", lat: 13.7563, lon: 100.5018, popular: false },
    BuiltinCity { name: "吉隆坡", aliases: &["kuala lumpur"], admin1: "吉隆坡", country: "马来西亚", lat: 3.1390, lon: 101.6869, popular: false },
    BuiltinCity { name: "悉尼", aliases: &["sydney"], admin1: "新南威尔士", country: "澳大利亚", lat: -33.8688, lon: 151.2093, popular: false },
    BuiltinCity { name: "墨尔本", aliases: &["melbourne"], admin1: "维多利亚", country: "澳大利亚", lat: -37.8136, lon: 144.9631, popular: false },
    BuiltinCity { name: "伦敦", aliases: &["london"], admin1: "英格兰", country: "英国", lat: 51.5074, lon: -0.1278, popular: false },
    BuiltinCity { name: "巴黎", aliases: &["paris"], admin1: "法兰西岛", country: "法国", lat: 48.8566, lon: 2.3522, popular: false },
    BuiltinCity { name: "柏林", aliases: &["berlin"], admin1: "柏林", country: "德国", lat: 52.5200, lon: 13.4050, popular: false },
    BuiltinCity { name: "纽约", aliases: &["new york", "nyc"], admin1: "纽约州", country: "美国", lat: 40.7128, lon: -74.0060, popular: false },
    BuiltinCity { name: "洛杉矶", aliases: &["los angeles", "la"], admin1: "加利福尼亚州", country: "美国", lat: 34.0522, lon: -118.2437, popular: false },
    BuiltinCity { name: "旧金山", aliases: &["san francisco", "sf"], admin1: "加利福尼亚州", country: "美国", lat: 37.7749, lon: -122.4194, popular: false },
    BuiltinCity { name: "西雅图", aliases: &["seattle"], admin1: "华盛顿州", country: "美国", lat: 47.6062, lon: -122.3321, popular: false },
    BuiltinCity { name: "多伦多", aliases: &["toronto"], admin1: "安大略省", country: "加拿大", lat: 43.6532, lon: -79.3832, popular: false },
    BuiltinCity { name: "温哥华", aliases: &["vancouver"], admin1: "不列颠哥伦比亚省", country: "加拿大", lat: 49.2827, lon: -123.1207, popular: false },
];

fn builtin_to_candidate(entry: &BuiltinCity) -> WeatherCityCandidate {
    WeatherCityCandidate {
        name: entry.name.to_string(),
        admin1: Some(entry.admin1.to_string()),
        country: entry.country.to_string(),
        lat: entry.lat,
        lon: entry.lon,
    }
}

/// Strip common Chinese administrative suffixes like "市", "特别行政区" when normalizing search terms.
fn normalize_city_query(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    for suffix in ["特别行政区", "自治区", "自治州", "地区", "盟"] {
        if let Some(stripped) = trimmed.strip_suffix(suffix) {
            if stripped.chars().count() >= 2 {
                return stripped.trim().to_string();
            }
        }
    }
    if let Some(stripped) = trimmed.strip_suffix('市') {
        if stripped.chars().count() >= 2 {
            return stripped.trim().to_string();
        }
    }
    trimmed.to_string()
}

fn clean_display_city_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stripped) = trimmed.strip_suffix('市') {
        if stripped.chars().count() >= 2 {
            return stripped.to_string();
        }
    }
    trimmed.to_string()
}

fn match_builtin_cities(query: &str) -> Vec<(i64, WeatherCityCandidate)> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let base = normalize_city_query(trimmed);
    let q_lower = trimmed.to_lowercase();
    let base_lower = base.to_lowercase();

    let mut matches = Vec::new();
    for entry in BUILTIN_CITIES {
        let name_lower = entry.name.to_lowercase();
        let exact = name_lower == q_lower
            || name_lower == base_lower
            || entry
                .aliases
                .iter()
                .any(|a| *a == q_lower || *a == base_lower);

        if exact {
            matches.push((1_000_000_000, builtin_to_candidate(entry)));
            continue;
        }

        let prefix = name_lower.starts_with(&base_lower)
            || entry.aliases.iter().any(|a| a.starts_with(&base_lower));
        if prefix {
            matches.push((500_000_000, builtin_to_candidate(entry)));
            continue;
        }

        let contains = name_lower.contains(&base_lower)
            || entry.admin1.to_lowercase().contains(&base_lower)
            || entry.aliases.iter().any(|a| a.contains(&base_lower));
        if contains {
            matches.push((100_000_000, builtin_to_candidate(entry)));
        }
    }
    matches
}

fn find_nearest_builtin_city(lat: f64, lon: f64) -> Option<(String, String)> {
    let mut best: Option<(f64, &BuiltinCity)> = None;
    for entry in BUILTIN_CITIES {
        let dlat = entry.lat - lat;
        let dlon = (entry.lon - lon) * lat.to_radians().cos();
        let dist_deg_sq = dlat * dlat + dlon * dlon;
        // ~0.55 deg ≈ 60 km
        if dist_deg_sq <= 0.30 && best.is_none_or(|(best_d, _)| dist_deg_sq < best_d) {
            best = Some((dist_deg_sq, entry));
        }
    }
    best.map(|(_, entry)| (entry.name.to_string(), entry.country.to_string()))
}

fn score_open_meteo_candidate(
    query_base: &str,
    name: &str,
    country_code: &str,
    feature_code: &str,
    population: i64,
) -> i64 {
    let mut score: i64 = 0;

    let q_lower = query_base.to_lowercase();
    let name_clean = clean_display_city_name(name).to_lowercase();
    if name_clean == q_lower || name.to_lowercase() == q_lower {
        score += 120_000_000;
    } else if name_clean.starts_with(&q_lower) {
        score += 40_000_000;
    }

    // Prefer capitals & higher-tier administrative seats over tiny villages/parks
    score += match feature_code {
        "PPLC" => 90_000_000,
        "PPLA" => 70_000_000,
        "PPLA2" => 50_000_000,
        "PPLA3" => 25_000_000,
        "PPLA4" => 5_000_000,
        "PPL" | "PPLG" | "PPLS" => 1_000_000,
        _ => -50_000_000, // Mountains, parks, islands, heliports
    };

    // For Chinese queries, prefer China / HK / MO / TW over random US/EU homonyms
    if contains_cjk(query_base) && matches!(country_code, "CN" | "HK" | "MO" | "TW") {
        score += 35_000_000;
    }

    score += population.min(50_000_000);
    score
}

async fn fetch_open_meteo_geocoding(
    client: &reqwest::Client,
    term: &str,
) -> Vec<(i64, WeatherCityCandidate)> {
    let url = format!(
        "https://geocoding-api.open-meteo.com/v1/search?name={}&count=10&language=zh&format=json",
        encode_uri_component(term)
    );

    let resp = match client
        .get(&url)
        .timeout(Duration::from_secs(WEATHER_TIMEOUT_SECS))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };

    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };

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
        if !feature_code.is_empty() && !feature_code.starts_with("PPL") && !feature_code.starts_with("ADM") {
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

        let score =
            score_open_meteo_candidate(&query_base, raw_name, country_code, feature_code, population);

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

async fn search_city_candidates(
    state: &Arc<AppState>,
    raw_query: &str,
) -> Vec<WeatherCityCandidate> {
    let trimmed = raw_query.trim();
    if trimmed.is_empty() {
        return BUILTIN_CITIES
            .iter()
            .filter(|c| c.popular)
            .map(builtin_to_candidate)
            .collect();
    }

    let base = normalize_city_query(trimmed);
    let cache_key = format!("weather:v2:cities:{}", base.to_lowercase());
    if let Some(val) = state.mem_cache_get(&cache_key).await {
        if let Ok(items) = serde_json::from_value::<Vec<WeatherCityCandidate>>(val) {
            return items;
        }
    }

    let mut scored = match_builtin_cities(trimmed);

    // Open-Meteo GeoNames indexes some Chinese cities with "市" (e.g. 长沙市/大理市/丽江市)
    // and others without "市" (e.g. 杭州/成都/武汉). Query both variants in parallel for CJK inputs.
    let should_query_with_shi =
        contains_cjk(&base) && !base.ends_with('市') && !base.ends_with('区') && !base.ends_with('县');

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

    if !deduped.is_empty() {
        if let Ok(val) = serde_json::to_value(&deduped) {
            state
                .mem_cache_set(cache_key, val, CITY_SEARCH_CACHE_TTL_SECS)
                .await;
        }
    }

    deduped
}

async fn reverse_geocode_coords(
    client: &reqwest::Client,
    lat: f64,
    lon: f64,
) -> (String, String) {
    let url = format!(
        "https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat:.4}&longitude={lon:.4}&localityLanguage=zh"
    );
    if let Ok(resp) = client
        .get(&url)
        .timeout(Duration::from_secs(REVERSE_GEO_TIMEOUT_SECS))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<Value>().await {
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
            }
        }
    }

    if let Some((name, country)) = find_nearest_builtin_city(lat, lon) {
        return (name, country);
    }

    ("当前位置".to_string(), "中国".to_string())
}

async fn search_weather_cities(
    State(state): State<Arc<AppState>>,
    AppQuery(params): AppQuery<CitySearchQuery>,
) -> AppResult<Json<ApiResponse<WeatherCitiesResponse>>> {
    let q = params.q.unwrap_or_default();
    let items = search_city_candidates(&state, &q).await;
    Ok(ApiResponse::ok(WeatherCitiesResponse { items }))
}

async fn get_weather(
    State(state): State<Arc<AppState>>,
    AppQuery(params): AppQuery<WeatherQuery>,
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

    let force_refresh = params.refresh.unwrap_or(false);

    let cache_key = match valid_coords {
        Some((lat, lon)) => {
            let name_tag = requested_city
                .as_deref()
                .map(|c| clean_display_city_name(c).to_lowercase())
                .unwrap_or_default();
            format!("weather:v2:coords:{lat:.2},{lon:.2}:{name_tag}")
        }
        None => {
            let city_key = normalize_city_query(requested_city.as_deref().unwrap_or("北京"))
                .to_lowercase();
            format!("weather:v2:city:{city_key}")
        }
    };

    if !force_refresh {
        if let Some(val) = state.mem_cache_get(&cache_key).await {
            if let Ok(resp) = serde_json::from_value::<WeatherResponse>(val) {
                return Ok(ApiResponse::ok(resp));
            }
        }
        if let Some(raw) = db::cache_get(&state.db, &cache_key).await {
            if let Ok(resp) = serde_json::from_str::<WeatherResponse>(&raw) {
                if let Ok(val) = serde_json::to_value(&resp) {
                    state
                        .mem_cache_set(cache_key, val, WEATHER_CACHE_TTL_SECS)
                        .await;
                }
                return Ok(ApiResponse::ok(resp));
            }
        }
    }

    let (city, country, lat, lon) = match valid_coords {
        Some((lat, lon)) => match requested_city {
            Some(c) => {
                let cleaned = clean_display_city_name(&c);
                let country = find_nearest_builtin_city(lat, lon)
                    .map(|(_, country)| country)
                    .unwrap_or_else(|| "中国".to_string());
                (cleaned, country, lat, lon)
            }
            None => {
                let (name, country) = reverse_geocode_coords(&state.http_client, lat, lon).await;
                (name, country, lat, lon)
            }
        },
        None => {
            let query_city = requested_city.unwrap_or_else(|| "北京".to_string());
            let candidates = search_city_candidates(&state, &query_city).await;
            let Some(best) = candidates.into_iter().next() else {
                return Err(AppError::NotFound(format!(
                    "未找到城市「{query_city}」，请检查拼写或从候选列表中选择"
                )));
            };
            (best.name, best.country, best.lat, best.lon)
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
                state
                    .mem_cache_set(cache_key, val, WEATHER_CACHE_TTL_SECS)
                    .await;
            }
            live
        }
        None => build_fallback_weather(&city, &country, lat, lon),
    };

    Ok(ApiResponse::ok(response))
}

async fn fetch_open_meteo_forecast(
    client: &reqwest::Client,
    city: &str,
    country: &str,
    lat: f64,
    lon: f64,
) -> Option<WeatherResponse> {
    let url = format!(
        "https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset&timezone=auto&forecast_days=5"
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
        let sunrises = daily.get("sunrise").and_then(|v| v.as_array());
        let sunsets = daily.get("sunset").and_then(|v| v.as_array());

        if let (Some(times), Some(maxes), Some(mins), Some(codes)) = (times, maxes, mins, codes) {
            for idx in 0..times.len() {
                if let (Some(date), Some(tmax), Some(tmin), Some(code)) = (
                    times.get(idx).and_then(|v| v.as_str()),
                    maxes.get(idx).and_then(|v| v.as_f64()),
                    mins.get(idx).and_then(|v| v.as_f64()),
                    codes.get(idx).and_then(|v| v.as_i64()),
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
                    daily_items.push(WeatherDailyItem {
                        date: date.to_string(),
                        temp_max: tmax,
                        temp_min: tmin,
                        weather_code: code,
                        condition_text: cond.to_string(),
                        sunrise,
                        sunset,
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

// ============================================================================
// Multi-Source Hot List Dual-Track Proxy (`GET /api/v1/widgets/hot`)
// ============================================================================

#[derive(Debug, Deserialize)]
struct HotListQuery {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    refresh: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotListItem {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotListResponse {
    pub source: String,
    pub source_name: String,
    pub updated_at: String,
    pub items: Vec<HotListItem>,
}

#[derive(Debug, Clone, Copy)]
pub struct HotSourceMeta {
    pub id: &'static str,
    pub name: &'static str,
    pub daily_hot_routes: &'static [&'static str],
}

pub fn resolve_hot_source(raw: Option<&str>) -> AppResult<HotSourceMeta> {
    let normalized = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("github")
        .to_ascii_lowercase();

    match normalized.as_str() {
        "github" => Ok(HotSourceMeta {
            id: "github",
            name: "GitHub Trending",
            daily_hot_routes: &["github", "hellogithub"],
        }),
        "hackernews" => Ok(HotSourceMeta {
            id: "hackernews",
            name: "Hacker News",
            daily_hot_routes: &["hackernews"],
        }),
        "v2ex" => Ok(HotSourceMeta {
            id: "v2ex",
            name: "V2EX 热门",
            daily_hot_routes: &["v2ex"],
        }),
        "bilibili" => Ok(HotSourceMeta {
            id: "bilibili",
            name: "哔哩哔哩热榜",
            daily_hot_routes: &["bilibili"],
        }),
        "juejin" => Ok(HotSourceMeta {
            id: "juejin",
            name: "稀土掘金",
            daily_hot_routes: &["juejin"],
        }),
        "sspai" => Ok(HotSourceMeta {
            id: "sspai",
            name: "少数派",
            daily_hot_routes: &["sspai"],
        }),
        "weibo" => Ok(HotSourceMeta {
            id: "weibo",
            name: "微博热搜",
            daily_hot_routes: &["weibo"],
        }),
        "zhihu" => Ok(HotSourceMeta {
            id: "zhihu",
            name: "知乎热榜",
            daily_hot_routes: &["zhihu"],
        }),
        _ => Err(AppError::BadRequest(
            "不支持的热榜源，支持: github, hackernews, v2ex, bilibili, juejin, sspai, weibo, zhihu"
                .to_string(),
        )),
    }
}

async fn get_hot_list(
    State(state): State<Arc<AppState>>,
    AppQuery(params): AppQuery<HotListQuery>,
) -> AppResult<Json<ApiResponse<HotListResponse>>> {
    let meta = resolve_hot_source(params.source.as_deref())?;
    let force_refresh = params.refresh.unwrap_or(false);
    let cache_key = format!("hot:v1:{}", meta.id);

    if !force_refresh {
        if let Some(val) = state.mem_cache_get(&cache_key).await {
            if let Ok(resp) = serde_json::from_value::<HotListResponse>(val) {
                return Ok(ApiResponse::ok(resp));
            }
        }
        if let Some(raw) = db::cache_get(&state.db, &cache_key).await {
            if let Ok(resp) = serde_json::from_str::<HotListResponse>(&raw) {
                if let Ok(val) = serde_json::to_value(&resp) {
                    state
                        .mem_cache_set(cache_key, val, HOT_MEM_CACHE_TTL_SECS)
                        .await;
                }
                return Ok(ApiResponse::ok(resp));
            }
        }
    }

    // Track 1: Optional configured DAILY_HOT_API_URL (e.g. http://localhost:6688)
    let mut fetched_items: Option<Vec<HotListItem>> = None;
    let configured_daily_hot = state
        .config
        .daily_hot_api_url
        .clone()
        .or_else(|| {
            std::env::var("DAILY_HOT_API_URL")
                .ok()
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| !s.is_empty())
        });

    if let Some(ref base_url) = configured_daily_hot {
        fetched_items = fetch_from_daily_hot_api(&state, base_url, meta).await;
    }

    // Track 2: Native Rust direct upstream fetchers (fallback or primary when DAILY_HOT_API_URL is unset)
    if fetched_items.as_ref().is_none_or(|list| list.is_empty()) {
        fetched_items = fetch_native_hot_items(&state.http_client, meta.id).await;
    }

    if let Some(mut items) = fetched_items.filter(|list| !list.is_empty()) {
        items.truncate(HOT_MAX_ITEMS);
        let resp = HotListResponse {
            source: meta.id.to_string(),
            source_name: meta.name.to_string(),
            updated_at: Utc::now().to_rfc3339(),
            items,
        };
        if let Ok(raw) = serde_json::to_string(&resp) {
            let _ = db::cache_set(&state.db, &cache_key, &raw, HOT_DB_CACHE_TTL_SECS).await;
        }
        if let Ok(val) = serde_json::to_value(&resp) {
            state
                .mem_cache_set(cache_key, val, HOT_MEM_CACHE_TTL_SECS)
                .await;
        }
        return Ok(ApiResponse::ok(resp));
    }

    // Stale-if-error fallback: return expired SQLite cache entry if external upstream is offline or rate-limited
    if let Some(stale_raw) = db::cache_get_allow_stale(&state.db, &cache_key).await {
        if let Ok(stale_resp) = serde_json::from_str::<HotListResponse>(&stale_raw) {
            return Ok(ApiResponse::ok(stale_resp));
        }
    }

    // Cold-cache offline fallback: never panic or return 500
    Ok(ApiResponse::ok(HotListResponse {
        source: meta.id.to_string(),
        source_name: meta.name.to_string(),
        updated_at: Utc::now().to_rfc3339(),
        items: Vec::new(),
    }))
}

async fn fetch_from_daily_hot_api(
    state: &Arc<AppState>,
    base_url: &str,
    meta: HotSourceMeta,
) -> Option<Vec<HotListItem>> {
    let parsed_base = url::Url::parse(base_url).ok()?;
    net_guard::validate_http_url_with_policy(&parsed_base, true).ok()?;

    let host = parsed_base.host_str().unwrap_or_default();
    let client = if is_loopback_host(host) {
        &state.daily_hot_http_client
    } else {
        &state.http_client
    };

    let base_clean = base_url.trim_end_matches('/');
    for route in meta.daily_hot_routes {
        let target_url = format!("{base_clean}/{route}");
        let Ok(resp) = client
            .get(&target_url)
            .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
            .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        if let Ok(body) = resp.json::<Value>().await {
            let items = parse_daily_hot_api_payload(&body);
            if !items.is_empty() {
                return Some(items);
            }
        }
    }
    None
}

pub fn parse_daily_hot_api_payload(body: &Value) -> Vec<HotListItem> {
    let arr = body
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| body.get("items").and_then(|v| v.as_array()));
    let Some(arr) = arr else {
        return Vec::new();
    };

    let mut items = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, row) in arr.iter().enumerate() {
        let Some(title) = row
            .get("title")
            .and_then(value_to_clean_string)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(url) = row
            .get("url")
            .and_then(value_to_clean_string)
            .or_else(|| row.get("mobileUrl").and_then(value_to_clean_string))
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        else {
            continue;
        };
        let id = row
            .get("id")
            .and_then(value_to_clean_string)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("hot-{}", idx + 1));
        let hot = row.get("hot").and_then(format_hot_value);
        let desc = row
            .get("desc")
            .and_then(value_to_clean_string)
            .or_else(|| row.get("author").and_then(value_to_clean_string))
            .map(|d| truncate_clean_text(&d, 140))
            .filter(|s| !s.is_empty());

        items.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
        if items.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    items
}

async fn fetch_native_hot_items(client: &reqwest::Client, source: &str) -> Option<Vec<HotListItem>> {
    match source {
        "github" => {
            let since = (Utc::now() - ChronoDuration::days(7))
                .format("%Y-%m-%d")
                .to_string();
            let url = format!(
                "https://api.github.com/search/repositories?q=created:>{since}&sort=stars&order=desc&per_page=30"
            );
            let resp = client
                .get(&url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header(reqwest::header::USER_AGENT, "WebDesk-HotList/0.1")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value = resp.json().await.ok()?;
            let items = parse_github_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "hackernews" => {
            let url = "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value = resp.json().await.ok()?;
            let items = parse_hackernews_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "v2ex" => {
            let url = "https://www.v2ex.com/api/topics/hot.json";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value = resp.json().await.ok()?;
            let items = parse_v2ex_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "bilibili" => {
            for url in [
                "https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
                "https://api.bilibili.com/x/web-interface/popular?ps=30&pn=1",
            ] {
                if let Ok(resp) = client
                    .get(url)
                    .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                    .header(reqwest::header::REFERER, "https://www.bilibili.com/")
                    .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.json::<Value>().await {
                            let items = parse_bilibili_hot(&body);
                            if !items.is_empty() {
                                return Some(items);
                            }
                        }
                    }
                }
            }
            None
        }
        "juejin" => {
            let url = "https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot&spider=0";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://juejin.cn/")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value = resp.json().await.ok()?;
            let items = parse_juejin_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "sspai" => {
            let url = "https://sspai.com/api/v1/article/tag/page/get?limit=30&offset=0&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0&released=false";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://sspai.com/")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value = resp.json().await.ok()?;
            let items = parse_sspai_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "weibo" => {
            let url = "https://weibo.com/ajax/side/hotSearch";
            let resp = client
                .get(url)
                .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                .header(reqwest::header::REFERER, "https://weibo.com/")
                .header(reqwest::header::ACCEPT, "application/json, text/plain, */*")
                .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body: Value = resp.json().await.ok()?;
            let items = parse_weibo_hot(&body);
            (!items.is_empty()).then_some(items)
        }
        "zhihu" => {
            for url in [
                "https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=30&desktop=true",
                "https://api.zhihu.com/topstory/hot-list?limit=30",
            ] {
                if let Ok(resp) = client
                    .get(url)
                    .header(reqwest::header::USER_AGENT, HOT_BROWSER_UA)
                    .header(reqwest::header::REFERER, "https://www.zhihu.com/hot")
                    .timeout(Duration::from_secs(HOT_TIMEOUT_SECS))
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.json::<Value>().await {
                            let items = parse_zhihu_hot(&body);
                            if !items.is_empty() {
                                return Some(items);
                            }
                        }
                    }
                }
            }
            None
        }
        _ => None,
    }
}

pub fn parse_github_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("items").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for repo in arr.iter().take(HOT_MAX_ITEMS) {
        let Some(title) = repo.get("full_name").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(url) = repo.get("html_url").and_then(value_to_clean_string) else {
            continue;
        };
        let id = repo
            .get("id")
            .and_then(value_to_clean_string)
            .unwrap_or_else(|| title.clone());
        let stars = repo
            .get("stargazers_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let lang = repo.get("language").and_then(value_to_clean_string);
        let hot = match lang {
            Some(l) if !l.is_empty() => Some(format!("★ {} · {l}", format_compact_count(stars))),
            _ => Some(format!("★ {}", format_compact_count(stars))),
        };
        let desc = repo
            .get("description")
            .and_then(value_to_clean_string)
            .map(|d| truncate_clean_text(&d, 140))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_hackernews_hot(body: &Value) -> Vec<HotListItem> {
    let Some(hits) = body.get("hits").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(hits.len().min(HOT_MAX_ITEMS));
    for hit in hits.iter().take(HOT_MAX_ITEMS) {
        let Some(id) = hit.get("objectID").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = hit.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = hit
            .get("url")
            .and_then(value_to_clean_string)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={id}"));
        let points = hit.get("points").and_then(|v| v.as_u64()).unwrap_or(0);
        let comments = hit.get("num_comments").and_then(|v| v.as_u64()).unwrap_or(0);
        let author = hit.get("author").and_then(value_to_clean_string);
        let hot = Some(format!("{points} pts"));
        let desc = match author {
            Some(a) if !a.is_empty() => Some(format!("{comments} comments · by {a}")),
            _ => Some(format!("{comments} comments")),
        };

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_v2ex_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr.iter().take(HOT_MAX_ITEMS) {
        let Some(id) = item.get("id").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = item
            .get("url")
            .and_then(value_to_clean_string)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .unwrap_or_else(|| format!("https://www.v2ex.com/t/{id}"));
        let replies = item.get("replies").and_then(|v| v.as_u64()).unwrap_or(0);
        let hot = Some(format!("{replies} 回复"));
        let node_title = item
            .get("node")
            .and_then(|n| n.get("title"))
            .and_then(value_to_clean_string);
        let content_snippet = item
            .get("content")
            .and_then(value_to_clean_string)
            .map(|c| truncate_clean_text(&c, 100))
            .filter(|s| !s.is_empty());
        let desc = match (node_title, content_snippet) {
            (Some(n), Some(c)) => Some(format!("{n} · {c}")),
            (Some(n), None) => Some(n),
            (None, Some(c)) => Some(c),
            (None, None) => None,
        };

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_bilibili_hot(body: &Value) -> Vec<HotListItem> {
    let Some(list) = body
        .get("data")
        .and_then(|d| d.get("list"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(list.len().min(HOT_MAX_ITEMS));
    for item in list.iter().take(HOT_MAX_ITEMS) {
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let bvid = item.get("bvid").and_then(value_to_clean_string);
        let aid = item.get("aid").and_then(value_to_clean_string);
        let id = bvid
            .clone()
            .or(aid.clone())
            .unwrap_or_else(|| title.clone());
        let url = item
            .get("short_link_v2")
            .and_then(value_to_clean_string)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
            .or_else(|| bvid.map(|bv| format!("https://www.bilibili.com/video/{bv}")))
            .or_else(|| aid.map(|av| format!("https://www.bilibili.com/video/av{av}")))
            .unwrap_or_else(|| "https://www.bilibili.com/v/popular/rank/all".to_string());
        let views = item
            .get("stat")
            .and_then(|s| s.get("view"))
            .and_then(|v| v.as_u64());
        let hot = views.map(|v| format!("{}播放", format_compact_cn_count(v)));
        let owner = item
            .get("owner")
            .and_then(|o| o.get("name"))
            .and_then(value_to_clean_string);
        let raw_desc = item
            .get("desc")
            .and_then(value_to_clean_string)
            .filter(|d| d != "-" && !d.is_empty())
            .map(|d| truncate_clean_text(&d, 100));
        let desc = match (owner, raw_desc) {
            (Some(up), Some(d)) => Some(format!("UP: {up} · {d}")),
            (Some(up), None) => Some(format!("UP: {up}")),
            (None, d) => d,
        };

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_juejin_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for row in arr.iter().take(HOT_MAX_ITEMS) {
        let content = row.get("content").unwrap_or(row);
        let Some(id) = content
            .get("content_id")
            .and_then(value_to_clean_string)
            .or_else(|| content.get("article_id").and_then(value_to_clean_string))
        else {
            continue;
        };
        let Some(title) = content.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = format!("https://juejin.cn/post/{id}");
        let hot_num = row
            .get("content_counter")
            .and_then(|c| c.get("hot_rank").or_else(|| c.get("view")))
            .and_then(|v| v.as_u64());
        let hot = hot_num.map(|n| format!("{} 热度", format_compact_cn_count(n)));
        let author = row
            .get("author")
            .and_then(|a| a.get("name"))
            .and_then(value_to_clean_string);
        let brief = content
            .get("brief")
            .and_then(value_to_clean_string)
            .map(|b| truncate_clean_text(&b, 120))
            .filter(|s| !s.is_empty());
        let desc = brief.or(author);

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_sspai_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for item in arr.iter().take(HOT_MAX_ITEMS) {
        let Some(id) = item.get("id").and_then(value_to_clean_string) else {
            continue;
        };
        let Some(title) = item.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let url = format!("https://sspai.com/post/{id}");
        let likes = item.get("like_count").and_then(|v| v.as_u64());
        let hot = likes.map(|l| format!("{l} 赞"));
        let desc = item
            .get("summary")
            .and_then(value_to_clean_string)
            .map(|s| truncate_clean_text(&s, 120))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

pub fn parse_weibo_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body
        .get("data")
        .and_then(|d| d.get("realtime"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, item) in arr.iter().enumerate() {
        // Skip commercial/ad entries when marked
        if item.get("is_ad").and_then(|v| v.as_i64()) == Some(1) {
            continue;
        }
        let Some(word) = item
            .get("note")
            .and_then(value_to_clean_string)
            .or_else(|| item.get("word").and_then(value_to_clean_string))
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let query_word = item
            .get("word")
            .and_then(value_to_clean_string)
            .unwrap_or_else(|| word.clone());
        let url = format!(
            "https://s.weibo.com/weibo?q=%23{}%23",
            encode_uri_component(&query_word)
        );
        let id = item
            .get("mid")
            .and_then(value_to_clean_string)
            .unwrap_or_else(|| format!("weibo-{}", idx + 1));
        let hot = item
            .get("num")
            .or_else(|| item.get("raw_hot"))
            .and_then(|v| v.as_u64())
            .map(format_compact_cn_count);
        let desc = item
            .get("label_name")
            .and_then(value_to_clean_string)
            .or_else(|| item.get("category").and_then(value_to_clean_string))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title: word,
            url,
            hot,
            desc,
        });
        if out.len() >= HOT_MAX_ITEMS {
            break;
        }
    }
    out
}

pub fn parse_zhihu_hot(body: &Value) -> Vec<HotListItem> {
    let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(arr.len().min(HOT_MAX_ITEMS));
    for (idx, item) in arr.iter().enumerate().take(HOT_MAX_ITEMS) {
        let target = item.get("target").unwrap_or(item);
        let Some(title) = target.get("title").and_then(value_to_clean_string) else {
            continue;
        };
        let qid = target.get("id").and_then(value_to_clean_string);
        let id = qid
            .clone()
            .or_else(|| item.get("id").and_then(value_to_clean_string))
            .unwrap_or_else(|| format!("zhihu-{}", idx + 1));
        let url = match qid {
            Some(ref q) if q.chars().all(|c| c.is_ascii_digit()) => {
                format!("https://www.zhihu.com/question/{q}")
            }
            _ => target
                .get("url")
                .and_then(value_to_clean_string)
                .map(|u| {
                    u.replace("https://api.zhihu.com/questions/", "https://www.zhihu.com/question/")
                        .replace("http://api.zhihu.com/questions/", "https://www.zhihu.com/question/")
                })
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                .unwrap_or_else(|| "https://www.zhihu.com/hot".to_string()),
        };
        let hot = item
            .get("detail_text")
            .and_then(value_to_clean_string)
            .filter(|s| !s.is_empty());
        let desc = target
            .get("excerpt")
            .and_then(value_to_clean_string)
            .map(|e| truncate_clean_text(&e, 140))
            .filter(|s| !s.is_empty());

        out.push(HotListItem {
            id,
            title,
            url,
            hot,
            desc,
        });
    }
    out
}

fn value_to_clean_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn format_hot_value(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                Some(format_compact_cn_count(u))
            } else {
                Some(n.to_string())
            }
        }
        _ => None,
    }
}

fn format_compact_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn format_compact_cn_count(n: u64) -> String {
    if n >= 100_000_000 {
        format!("{:.1}亿", n as f64 / 100_000_000.0)
    } else if n >= 10_000 {
        format!("{:.1}万", n as f64 / 10_000.0)
    } else {
        n.to_string()
    }
}

fn truncate_clean_text(s: &str, max_chars: usize) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

// ============================================================================
// Daily Quote / Hitokoto Proxy with Static Offline Fallback (`GET /api/v1/widgets/quote`)
// ============================================================================

#[derive(Debug, Deserialize)]
struct QuoteQuery {
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    refresh: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteResponse {
    pub text: String,
    pub from: String,
    pub author: String,
}

pub struct StaticQuote {
    pub cat: &'static str,
    pub text: &'static str,
    pub from: &'static str,
    pub author: &'static str,
}

/// 48 curated Chinese poems, classical maxims, and literary quotes for 100% reliable offline fallback.
pub const STATIC_QUOTES: &[StaticQuote] = &[
    StaticQuote { cat: "i", text: "海内存知己，天涯若比邻。", from: "送杜少府之任蜀州", author: "王勃" },
    StaticQuote { cat: "i", text: "长风破浪会有时，直挂云帆济沧海。", from: "行路难·其一", author: "李白" },
    StaticQuote { cat: "i", text: "落霞与孤鹜齐飞，秋水共长天一色。", from: "滕王阁序", author: "王勃" },
    StaticQuote { cat: "i", text: "星垂平野阔，月涌大江流。", from: "旅夜书怀", author: "杜甫" },
    StaticQuote { cat: "i", text: "明月松间照，清泉石上流。", from: "山居秋暝", author: "王维" },
    StaticQuote { cat: "i", text: "行到水穷处，坐看云起时。", from: "终南别业", author: "王维" },
    StaticQuote { cat: "i", text: "采菊东篱下，悠然见南山。", from: "饮酒·其五", author: "陶渊明" },
    StaticQuote { cat: "i", text: "莫听穿林打叶声，何妨吟啸且徐行。", from: "定风波", author: "苏轼" },
    StaticQuote { cat: "i", text: "竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。", from: "定风波", author: "苏轼" },
    StaticQuote { cat: "i", text: "人生如逆旅，我亦是行人。", from: "临江仙·送钱穆父", author: "苏轼" },
    StaticQuote { cat: "i", text: "清风徐来，水波不兴。", from: "赤壁赋", author: "苏轼" },
    StaticQuote { cat: "i", text: "人间有味是清欢。", from: "浣溪沙·细雨斜风作晓寒", author: "苏轼" },
    StaticQuote { cat: "i", text: "醉后不知天在水，满船清梦压星河。", from: "题龙阳县青草湖", author: "唐温如" },
    StaticQuote { cat: "i", text: "山重水复疑无路，柳暗花明又一村。", from: "游山西村", author: "陆游" },
    StaticQuote { cat: "i", text: "纸上得来终觉浅，绝知此事要躬行。", from: "冬夜读书示子聿", author: "陆游" },
    StaticQuote { cat: "i", text: "问渠那得清如许？为有源头活水来。", from: "观书有感", author: "朱熹" },
    StaticQuote { cat: "i", text: "欲穷千里目，更上一层楼。", from: "登鹳雀楼", author: "王之涣" },
    StaticQuote { cat: "i", text: "会当凌绝顶，一览众山小。", from: "望岳", author: "杜甫" },
    StaticQuote { cat: "i", text: "春风得意马蹄疾，一日看尽长安花。", from: "登科后", author: "孟郊" },
    StaticQuote { cat: "i", text: "青山一道同云雨，明月何曾是两乡。", from: "送柴侍御", author: "王昌龄" },
    StaticQuote { cat: "i", text: "晚来天欲雪，能饮一杯无？", from: "问刘十九", author: "白居易" },
    StaticQuote { cat: "i", text: "掬水月在手，弄花香满衣。", from: "春山夜月", author: "于良史" },
    StaticQuote { cat: "i", text: "云想衣裳花想容，春风拂槛露华浓。", from: "清平调·其一", author: "李白" },
    StaticQuote { cat: "i", text: "大鹏一日同风起，扶摇直上九万里。", from: "上李邕", author: "李白" },
    StaticQuote { cat: "k", text: "天行健，君子以自强不息；地势坤，君子以厚德载物。", from: "周易", author: "先秦诸子" },
    StaticQuote { cat: "k", text: "不积跬步，无以至千里；不积小流，无以成江海。", from: "劝学", author: "荀子" },
    StaticQuote { cat: "k", text: "知之者不如好之者，好之者不如乐之者。", from: "论语·雍也", author: "孔子" },
    StaticQuote { cat: "k", text: "博学之，审问之，慎思之，明辨之，笃行之。", from: "礼记·中庸", author: "子思" },
    StaticQuote { cat: "k", text: "吾生也有涯，而知也无涯。", from: "庄子·养生主", author: "庄子" },
    StaticQuote { cat: "k", text: "北冥有鱼，其名为鲲。鲲之大，不知其几千里也。", from: "庄子·逍遥游", author: "庄子" },
    StaticQuote { cat: "k", text: "千里之行，始于足下。", from: "道德经", author: "老子" },
    StaticQuote { cat: "k", text: "大音希声，大象无形。", from: "道德经", author: "老子" },
    StaticQuote { cat: "k", text: "上善若水。水善利万物而不争。", from: "道德经", author: "老子" },
    StaticQuote { cat: "k", text: "穷则独善其身，达则兼济天下。", from: "孟子·尽心上", author: "孟子" },
    StaticQuote { cat: "k", text: "不以物喜，不以己悲。", from: "岳阳楼记", author: "范仲淹" },
    StaticQuote { cat: "k", text: "非淡泊无以明志，非宁静无以致远。", from: "诫子书", author: "诸葛亮" },
    StaticQuote { cat: "k", text: "业精于勤，荒于嬉；行成于思，毁于随。", from: "进学解", author: "韩愈" },
    StaticQuote { cat: "k", text: "知行合一，致良知。", from: "传习录", author: "王阳明" },
    StaticQuote { cat: "d", text: "世界上只有一种真正的英雄主义，那就是认清生活的真相后依然热爱生活。", from: "米开朗琪罗传", author: "罗曼·罗兰" },
    StaticQuote { cat: "d", text: "我们都在阴沟里，但仍有人仰望星空。", from: "温夫人的扇子", author: "奥斯卡·王尔德" },
    StaticQuote { cat: "d", text: "凡是过往，皆为序章。", from: "暴风雨", author: "莎士比亚" },
    StaticQuote { cat: "d", text: "未经审视的人生是不值得过的。", from: "申辩篇", author: "苏格拉底" },
    StaticQuote { cat: "d", text: "万物皆有裂痕，那是光照进来的地方。", from: "Anthem", author: "莱昂纳德·科恩" },
    StaticQuote { cat: "d", text: "生活不是等待暴风雨过去，而是学会在雨中翩翩起舞。", from: "散文集", author: "维维安·格林" },
    StaticQuote { cat: "d", text: "满地都是六便士，他却抬头看见了月亮。", from: "月亮与六便士", author: "毛姆" },
    StaticQuote { cat: "d", text: "岁月不饶人，我亦未曾饶过岁月。", from: "云雀叫了一整天", author: "木心" },
    StaticQuote { cat: "d", text: "一个人可以被毁灭，但不能被打败。", from: "老人与海", author: "海明威" },
    StaticQuote { cat: "d", text: "把每一天当作生命的最后一天来过，总有一天你会是对的。", from: "斯坦福演讲", author: "史蒂夫·乔布斯" },
];

fn normalize_quote_category(raw: Option<&str>) -> Option<&'static str> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty())?;
    match trimmed.to_ascii_lowercase().as_str() {
        "a" | "anime" => Some("a"),
        "b" | "comic" => Some("b"),
        "c" | "game" => Some("c"),
        "d" | "literature" => Some("d"),
        "e" | "original" => Some("e"),
        "f" | "internet" => Some("f"),
        "g" | "other" => Some("g"),
        "h" | "movie" => Some("h"),
        "i" | "poetry" | "poem" => Some("i"),
        "j" | "music" => Some("j"),
        "k" | "philosophy" => Some("k"),
        "l" | "humor" => Some("l"),
        "all" => None,
        _ => None,
    }
}

pub fn pick_fallback_quote(category: Option<&str>) -> QuoteResponse {
    let hitokoto_cat = normalize_quote_category(category);
    let mut rng = rand::thread_rng();

    if let Some(cat) = hitokoto_cat {
        let filtered: Vec<&StaticQuote> =
            STATIC_QUOTES.iter().filter(|q| q.cat == cat).collect();
        if let Some(chosen) = filtered.choose(&mut rng) {
            return QuoteResponse {
                text: chosen.text.to_string(),
                from: chosen.from.to_string(),
                author: chosen.author.to_string(),
            };
        }
    }

    let chosen = STATIC_QUOTES
        .choose(&mut rng)
        .unwrap_or(&STATIC_QUOTES[0]);
    QuoteResponse {
        text: chosen.text.to_string(),
        from: chosen.from.to_string(),
        author: chosen.author.to_string(),
    }
}

async fn get_daily_quote(
    State(state): State<Arc<AppState>>,
    AppQuery(params): AppQuery<QuoteQuery>,
) -> AppResult<Json<ApiResponse<QuoteResponse>>> {
    let hitokoto_cat = normalize_quote_category(params.category.as_deref());
    let force_refresh = params.refresh.unwrap_or(false);
    let cache_key = format!("quote:v1:{}", hitokoto_cat.unwrap_or("all"));

    if !force_refresh {
        if let Some(val) = state.mem_cache_get(&cache_key).await {
            if let Ok(cached) = serde_json::from_value::<QuoteResponse>(val) {
                return Ok(ApiResponse::ok(cached));
            }
        }
    }

    let url = match hitokoto_cat {
        Some(c) => format!("https://v1.hitokoto.cn/?c={c}&encode=json"),
        None => "https://v1.hitokoto.cn/?encode=json".to_string(),
    };

    if let Ok(resp) = state
        .http_client
        .get(&url)
        .timeout(Duration::from_secs(QUOTE_TIMEOUT_SECS))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<Value>().await {
                if let Some(text) = body
                    .get("hitokoto")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let from = body
                        .get("from")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("一言")
                        .to_string();
                    let author = body
                        .get("from_who")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("佚名")
                        .to_string();

                    let quote = QuoteResponse {
                        text: text.to_string(),
                        from,
                        author,
                    };
                    if let Ok(val) = serde_json::to_value(&quote) {
                        state
                            .mem_cache_set(cache_key, val, QUOTE_MEM_CACHE_TTL_SECS)
                            .await;
                    }
                    return Ok(ApiResponse::ok(quote));
                }
            }
        }
    }

    Ok(ApiResponse::ok(pick_fallback_quote(
        params.category.as_deref(),
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_chinese_city_suffixes() {
        assert_eq!(normalize_city_query("杭州市"), "杭州");
        assert_eq!(normalize_city_query("上海市"), "上海");
        assert_eq!(normalize_city_query("香港特别行政区"), "香港");
        assert_eq!(normalize_city_query("  成都  "), "成都");
        assert_eq!(normalize_city_query("市"), "市");
    }

    #[test]
    fn builtin_matches_exact_cities_and_aliases() {
        let hz = match_builtin_cities("杭州市");
        assert!(!hz.is_empty());
        assert_eq!(hz[0].1.name, "杭州");
        assert!((hz[0].1.lat - 30.2741).abs() < 0.01);

        let cs = match_builtin_cities("长沙");
        assert!(!cs.is_empty());
        assert_eq!(cs[0].1.name, "长沙");
        assert_eq!(cs[0].1.admin1.as_deref(), Some("湖南省"));

        let tokyo = match_builtin_cities("东京");
        assert!(!tokyo.is_empty());
        assert_eq!(tokyo[0].1.country, "日本");

        let invalid = match_builtin_cities("不存在的城市xyz123");
        assert!(invalid.is_empty());
    }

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
        assert!(fallback.daily[0].sunrise.as_deref().unwrap().contains("T06:30"));
        assert!(fallback.daily[0].sunset.as_deref().unwrap().contains("T18:15"));
    }

    #[test]
    fn static_quotes_library_has_at_least_40_entries_and_returns_valid_quotes() {
        assert!(
            STATIC_QUOTES.len() >= 40,
            "expected >= 40 curated fallback quotes, got {}",
            STATIC_QUOTES.len()
        );
        for cat in [None, Some("poetry"), Some("philosophy"), Some("literature"), Some("unknown")] {
            let q = pick_fallback_quote(cat);
            assert!(!q.text.is_empty());
            assert!(!q.from.is_empty());
            assert!(!q.author.is_empty());
        }
    }

    #[test]
    fn hot_sources_and_payload_parsers_normalize_all_8_platforms() {
        for valid in [
            "github",
            "hackernews",
            "v2ex",
            "bilibili",
            "juejin",
            "sspai",
            "weibo",
            "zhihu",
        ] {
            let meta = resolve_hot_source(Some(valid)).expect("valid hot source");
            assert_eq!(meta.id, valid);
            assert!(!meta.name.is_empty());
        }
        assert!(resolve_hot_source(None).is_ok());
        assert!(resolve_hot_source(Some("invalid_source")).is_err());

        let daily_hot_sample = serde_json::json!({
            "code": 200,
            "data": [{
                "id": 101,
                "title": "Rust 2026 生态报告",
                "url": "https://example.com/rust-2026",
                "hot": 125000,
                "desc": "高性能后端实践"
            }]
        });
        let parsed_dh = parse_daily_hot_api_payload(&daily_hot_sample);
        assert_eq!(parsed_dh.len(), 1);
        assert_eq!(parsed_dh[0].id, "101");
        assert_eq!(parsed_dh[0].title, "Rust 2026 生态报告");
        assert_eq!(parsed_dh[0].hot.as_deref(), Some("12.5万"));

        let gh_sample = serde_json::json!({
            "items": [{
                "id": 42,
                "full_name": "tokio-rs/axum",
                "html_url": "https://github.com/tokio-rs/axum",
                "stargazers_count": 21500,
                "language": "Rust",
                "description": "Web framework"
            }]
        });
        let gh = parse_github_hot(&gh_sample);
        assert_eq!(gh.len(), 1);
        assert_eq!(gh[0].title, "tokio-rs/axum");
        assert_eq!(gh[0].hot.as_deref(), Some("★ 21.5k · Rust"));

        let hn_sample = serde_json::json!({
            "hits": [{
                "objectID": "999",
                "title": "Show HN: WebDesk",
                "points": 320,
                "num_comments": 85,
                "author": "alice"
            }]
        });
        let hn = parse_hackernews_hot(&hn_sample);
        assert_eq!(hn.len(), 1);
        assert_eq!(hn[0].url, "https://news.ycombinator.com/item?id=999");
        assert_eq!(hn[0].hot.as_deref(), Some("320 pts"));
    }
}
