use std::{sync::Arc, time::Duration};

use axum::{
    extract::State,
    routing::get,
    Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    db,
    error::{AppError, AppQuery, AppResult},
    models::{ApiResponse, AppState},
    routes::search::urlencoding_encode,
};

const WEATHER_CACHE_TTL_SECS: i64 = 30 * 60;
const CITY_SEARCH_CACHE_TTL_SECS: i64 = 24 * 60 * 60;
const WEATHER_TIMEOUT_SECS: u64 = 6;
const REVERSE_GEO_TIMEOUT_SECS: u64 = 3;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/widgets/weather", get(get_weather))
        .route("/widgets/weather/cities", get(search_weather_cities))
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

fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        let u = c as u32;
        (0x4E00..=0x9FFF).contains(&u) || (0x3400..=0x4DBF).contains(&u)
    })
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
        if dist_deg_sq <= 0.30 {
            if best.map_or(true, |(best_d, _)| dist_deg_sq < best_d) {
                best = Some((dist_deg_sq, entry));
            }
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
    if contains_cjk(query_base) {
        if matches!(country_code, "CN" | "HK" | "MO" | "TW") {
            score += 35_000_000;
        }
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
        urlencoding_encode(term)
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
    scored.sort_by(|a, b| b.0.cmp(&a.0));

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
}
