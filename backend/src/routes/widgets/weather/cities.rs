use crate::utils::contains_cjk;

use super::WeatherCityCandidate;

pub(super) struct BuiltinCity {
    pub(super) name: &'static str,
    pub(super) aliases: &'static [&'static str],
    pub(super) admin1: &'static str,
    pub(super) country: &'static str,
    pub(super) lat: f64,
    pub(super) lon: f64,
    pub(super) popular: bool,
}

pub(super) const BUILTIN_CITIES: &[BuiltinCity] = &[
    // Popular curated cities (first 12 shown by default)
    BuiltinCity {
        name: "北京",
        aliases: &["beijing", "peking"],
        admin1: "北京市",
        country: "中国",
        lat: 39.9042,
        lon: 116.4074,
        popular: true,
    },
    BuiltinCity {
        name: "上海",
        aliases: &["shanghai"],
        admin1: "上海市",
        country: "中国",
        lat: 31.2304,
        lon: 121.4737,
        popular: true,
    },
    BuiltinCity {
        name: "广州",
        aliases: &["guangzhou", "canton"],
        admin1: "广东省",
        country: "中国",
        lat: 23.1291,
        lon: 113.2644,
        popular: true,
    },
    BuiltinCity {
        name: "深圳",
        aliases: &["shenzhen"],
        admin1: "广东省",
        country: "中国",
        lat: 22.5431,
        lon: 114.0579,
        popular: true,
    },
    BuiltinCity {
        name: "杭州",
        aliases: &["hangzhou"],
        admin1: "浙江省",
        country: "中国",
        lat: 30.2741,
        lon: 120.1551,
        popular: true,
    },
    BuiltinCity {
        name: "成都",
        aliases: &["chengdu"],
        admin1: "四川省",
        country: "中国",
        lat: 30.5728,
        lon: 104.0668,
        popular: true,
    },
    BuiltinCity {
        name: "武汉",
        aliases: &["wuhan"],
        admin1: "湖北省",
        country: "中国",
        lat: 30.5928,
        lon: 114.3055,
        popular: true,
    },
    BuiltinCity {
        name: "西安",
        aliases: &["xian", "xi'an"],
        admin1: "陕西省",
        country: "中国",
        lat: 34.3416,
        lon: 108.9398,
        popular: true,
    },
    BuiltinCity {
        name: "南京",
        aliases: &["nanjing"],
        admin1: "江苏省",
        country: "中国",
        lat: 32.0603,
        lon: 118.7969,
        popular: true,
    },
    BuiltinCity {
        name: "苏州",
        aliases: &["suzhou"],
        admin1: "江苏省",
        country: "中国",
        lat: 31.2989,
        lon: 120.5853,
        popular: true,
    },
    BuiltinCity {
        name: "长沙",
        aliases: &["changsha"],
        admin1: "湖南省",
        country: "中国",
        lat: 28.2282,
        lon: 112.9388,
        popular: true,
    },
    BuiltinCity {
        name: "重庆",
        aliases: &["chongqing"],
        admin1: "重庆市",
        country: "中国",
        lat: 29.5630,
        lon: 106.5516,
        popular: true,
    },
    // Other major Chinese cities & tourist hubs
    BuiltinCity {
        name: "天津",
        aliases: &["tianjin"],
        admin1: "天津市",
        country: "中国",
        lat: 39.0842,
        lon: 117.2009,
        popular: false,
    },
    BuiltinCity {
        name: "郑州",
        aliases: &["zhengzhou"],
        admin1: "河南省",
        country: "中国",
        lat: 34.7466,
        lon: 113.6253,
        popular: false,
    },
    BuiltinCity {
        name: "青岛",
        aliases: &["qingdao"],
        admin1: "山东省",
        country: "中国",
        lat: 36.0671,
        lon: 120.3826,
        popular: false,
    },
    BuiltinCity {
        name: "济南",
        aliases: &["jinan"],
        admin1: "山东省",
        country: "中国",
        lat: 36.6512,
        lon: 117.1201,
        popular: false,
    },
    BuiltinCity {
        name: "厦门",
        aliases: &["xiamen"],
        admin1: "福建省",
        country: "中国",
        lat: 24.4798,
        lon: 118.0894,
        popular: false,
    },
    BuiltinCity {
        name: "福州",
        aliases: &["fuzhou"],
        admin1: "福建省",
        country: "中国",
        lat: 26.0745,
        lon: 119.2965,
        popular: false,
    },
    BuiltinCity {
        name: "宁波",
        aliases: &["ningbo"],
        admin1: "浙江省",
        country: "中国",
        lat: 29.8683,
        lon: 121.5440,
        popular: false,
    },
    BuiltinCity {
        name: "温州",
        aliases: &["wenzhou"],
        admin1: "浙江省",
        country: "中国",
        lat: 27.9938,
        lon: 120.6994,
        popular: false,
    },
    BuiltinCity {
        name: "合肥",
        aliases: &["hefei"],
        admin1: "安徽省",
        country: "中国",
        lat: 31.8206,
        lon: 117.2272,
        popular: false,
    },
    BuiltinCity {
        name: "南昌",
        aliases: &["nanchang"],
        admin1: "江西省",
        country: "中国",
        lat: 28.6820,
        lon: 115.8579,
        popular: false,
    },
    BuiltinCity {
        name: "沈阳",
        aliases: &["shenyang"],
        admin1: "辽宁省",
        country: "中国",
        lat: 41.8057,
        lon: 123.4315,
        popular: false,
    },
    BuiltinCity {
        name: "大连",
        aliases: &["dalian"],
        admin1: "辽宁省",
        country: "中国",
        lat: 38.9140,
        lon: 121.6147,
        popular: false,
    },
    BuiltinCity {
        name: "长春",
        aliases: &["changchun"],
        admin1: "吉林省",
        country: "中国",
        lat: 43.8171,
        lon: 125.3235,
        popular: false,
    },
    BuiltinCity {
        name: "哈尔滨",
        aliases: &["harbin", "haerbin"],
        admin1: "黑龙江省",
        country: "中国",
        lat: 45.8038,
        lon: 126.5349,
        popular: false,
    },
    BuiltinCity {
        name: "石家庄",
        aliases: &["shijiazhuang"],
        admin1: "河北省",
        country: "中国",
        lat: 38.0428,
        lon: 114.5149,
        popular: false,
    },
    BuiltinCity {
        name: "太原",
        aliases: &["taiyuan"],
        admin1: "山西省",
        country: "中国",
        lat: 37.8706,
        lon: 112.5489,
        popular: false,
    },
    BuiltinCity {
        name: "呼和浩特",
        aliases: &["hohhot", "huhehaote"],
        admin1: "内蒙古",
        country: "中国",
        lat: 40.8426,
        lon: 111.7492,
        popular: false,
    },
    BuiltinCity {
        name: "昆明",
        aliases: &["kunming"],
        admin1: "云南省",
        country: "中国",
        lat: 24.8801,
        lon: 102.8329,
        popular: false,
    },
    BuiltinCity {
        name: "大理",
        aliases: &["dali"],
        admin1: "云南省",
        country: "中国",
        lat: 25.6065,
        lon: 100.2676,
        popular: false,
    },
    BuiltinCity {
        name: "丽江",
        aliases: &["lijiang"],
        admin1: "云南省",
        country: "中国",
        lat: 26.8550,
        lon: 100.2277,
        popular: false,
    },
    BuiltinCity {
        name: "贵阳",
        aliases: &["guiyang"],
        admin1: "贵州省",
        country: "中国",
        lat: 26.6470,
        lon: 106.6302,
        popular: false,
    },
    BuiltinCity {
        name: "南宁",
        aliases: &["nanning"],
        admin1: "广西",
        country: "中国",
        lat: 22.8170,
        lon: 108.3665,
        popular: false,
    },
    BuiltinCity {
        name: "桂林",
        aliases: &["guilin"],
        admin1: "广西",
        country: "中国",
        lat: 25.2736,
        lon: 110.2900,
        popular: false,
    },
    BuiltinCity {
        name: "海口",
        aliases: &["haikou"],
        admin1: "海南省",
        country: "中国",
        lat: 20.0440,
        lon: 110.1999,
        popular: false,
    },
    BuiltinCity {
        name: "三亚",
        aliases: &["sanya"],
        admin1: "海南省",
        country: "中国",
        lat: 18.2528,
        lon: 109.5119,
        popular: false,
    },
    BuiltinCity {
        name: "兰州",
        aliases: &["lanzhou"],
        admin1: "甘肃省",
        country: "中国",
        lat: 36.0611,
        lon: 103.8343,
        popular: false,
    },
    BuiltinCity {
        name: "西宁",
        aliases: &["xining"],
        admin1: "青海省",
        country: "中国",
        lat: 36.6171,
        lon: 101.7782,
        popular: false,
    },
    BuiltinCity {
        name: "银川",
        aliases: &["yinchuan"],
        admin1: "宁夏",
        country: "中国",
        lat: 38.4872,
        lon: 106.2309,
        popular: false,
    },
    BuiltinCity {
        name: "乌鲁木齐",
        aliases: &["urumqi", "wulumuqi"],
        admin1: "新疆",
        country: "中国",
        lat: 43.8256,
        lon: 87.6168,
        popular: false,
    },
    BuiltinCity {
        name: "拉萨",
        aliases: &["lhasa", "lasa"],
        admin1: "西藏",
        country: "中国",
        lat: 29.6500,
        lon: 91.1000,
        popular: false,
    },
    BuiltinCity {
        name: "无锡",
        aliases: &["wuxi"],
        admin1: "江苏省",
        country: "中国",
        lat: 31.4912,
        lon: 120.3119,
        popular: false,
    },
    BuiltinCity {
        name: "常州",
        aliases: &["changzhou"],
        admin1: "江苏省",
        country: "中国",
        lat: 31.8112,
        lon: 119.9741,
        popular: false,
    },
    BuiltinCity {
        name: "佛山",
        aliases: &["foshan"],
        admin1: "广东省",
        country: "中国",
        lat: 23.0215,
        lon: 113.1214,
        popular: false,
    },
    BuiltinCity {
        name: "东莞",
        aliases: &["dongguan"],
        admin1: "广东省",
        country: "中国",
        lat: 23.0207,
        lon: 113.7518,
        popular: false,
    },
    BuiltinCity {
        name: "珠海",
        aliases: &["zhuhai"],
        admin1: "广东省",
        country: "中国",
        lat: 22.2710,
        lon: 113.5767,
        popular: false,
    },
    BuiltinCity {
        name: "泉州",
        aliases: &["quanzhou"],
        admin1: "福建省",
        country: "中国",
        lat: 24.8741,
        lon: 118.6757,
        popular: false,
    },
    BuiltinCity {
        name: "烟台",
        aliases: &["yantai"],
        admin1: "山东省",
        country: "中国",
        lat: 37.4638,
        lon: 121.4479,
        popular: false,
    },
    BuiltinCity {
        name: "张家界",
        aliases: &["zhangjiajie"],
        admin1: "湖南省",
        country: "中国",
        lat: 29.1171,
        lon: 110.4792,
        popular: false,
    },
    BuiltinCity {
        name: "香港",
        aliases: &["hong kong", "hongkong", "hk"],
        admin1: "香港",
        country: "中国",
        lat: 22.3193,
        lon: 114.1694,
        popular: false,
    },
    BuiltinCity {
        name: "澳门",
        aliases: &["macau", "macao"],
        admin1: "澳门",
        country: "中国",
        lat: 22.1987,
        lon: 113.5439,
        popular: false,
    },
    BuiltinCity {
        name: "台北",
        aliases: &["taipei", "臺北"],
        admin1: "台湾",
        country: "中国",
        lat: 25.0330,
        lon: 121.5654,
        popular: false,
    },
    BuiltinCity {
        name: "高雄",
        aliases: &["kaohsiung"],
        admin1: "台湾",
        country: "中国",
        lat: 22.6273,
        lon: 120.3014,
        popular: false,
    },
    // Major international cities
    BuiltinCity {
        name: "东京",
        aliases: &["tokyo", "東京"],
        admin1: "东京都",
        country: "日本",
        lat: 35.6895,
        lon: 139.6917,
        popular: false,
    },
    BuiltinCity {
        name: "大阪",
        aliases: &["osaka"],
        admin1: "大阪府",
        country: "日本",
        lat: 34.6937,
        lon: 135.5023,
        popular: false,
    },
    BuiltinCity {
        name: "首尔",
        aliases: &["seoul"],
        admin1: "首尔",
        country: "韩国",
        lat: 37.5665,
        lon: 126.9780,
        popular: false,
    },
    BuiltinCity {
        name: "新加坡",
        aliases: &["singapore"],
        admin1: "新加坡",
        country: "新加坡",
        lat: 1.3521,
        lon: 103.8198,
        popular: false,
    },
    BuiltinCity {
        name: "曼谷",
        aliases: &["bangkok"],
        admin1: "曼谷",
        country: "泰国",
        lat: 13.7563,
        lon: 100.5018,
        popular: false,
    },
    BuiltinCity {
        name: "吉隆坡",
        aliases: &["kuala lumpur"],
        admin1: "吉隆坡",
        country: "马来西亚",
        lat: 3.1390,
        lon: 101.6869,
        popular: false,
    },
    BuiltinCity {
        name: "悉尼",
        aliases: &["sydney"],
        admin1: "新南威尔士",
        country: "澳大利亚",
        lat: -33.8688,
        lon: 151.2093,
        popular: false,
    },
    BuiltinCity {
        name: "墨尔本",
        aliases: &["melbourne"],
        admin1: "维多利亚",
        country: "澳大利亚",
        lat: -37.8136,
        lon: 144.9631,
        popular: false,
    },
    BuiltinCity {
        name: "伦敦",
        aliases: &["london"],
        admin1: "英格兰",
        country: "英国",
        lat: 51.5074,
        lon: -0.1278,
        popular: false,
    },
    BuiltinCity {
        name: "巴黎",
        aliases: &["paris"],
        admin1: "法兰西岛",
        country: "法国",
        lat: 48.8566,
        lon: 2.3522,
        popular: false,
    },
    BuiltinCity {
        name: "柏林",
        aliases: &["berlin"],
        admin1: "柏林",
        country: "德国",
        lat: 52.5200,
        lon: 13.4050,
        popular: false,
    },
    BuiltinCity {
        name: "纽约",
        aliases: &["new york", "nyc"],
        admin1: "纽约州",
        country: "美国",
        lat: 40.7128,
        lon: -74.0060,
        popular: false,
    },
    BuiltinCity {
        name: "洛杉矶",
        aliases: &["los angeles", "la"],
        admin1: "加利福尼亚州",
        country: "美国",
        lat: 34.0522,
        lon: -118.2437,
        popular: false,
    },
    BuiltinCity {
        name: "旧金山",
        aliases: &["san francisco", "sf"],
        admin1: "加利福尼亚州",
        country: "美国",
        lat: 37.7749,
        lon: -122.4194,
        popular: false,
    },
    BuiltinCity {
        name: "西雅图",
        aliases: &["seattle"],
        admin1: "华盛顿州",
        country: "美国",
        lat: 47.6062,
        lon: -122.3321,
        popular: false,
    },
    BuiltinCity {
        name: "多伦多",
        aliases: &["toronto"],
        admin1: "安大略省",
        country: "加拿大",
        lat: 43.6532,
        lon: -79.3832,
        popular: false,
    },
    BuiltinCity {
        name: "温哥华",
        aliases: &["vancouver"],
        admin1: "不列颠哥伦比亚省",
        country: "加拿大",
        lat: 49.2827,
        lon: -123.1207,
        popular: false,
    },
];

pub(super) fn builtin_to_candidate(entry: &BuiltinCity) -> WeatherCityCandidate {
    WeatherCityCandidate {
        name: entry.name.to_string(),
        admin1: Some(entry.admin1.to_string()),
        country: entry.country.to_string(),
        lat: entry.lat,
        lon: entry.lon,
    }
}

pub(super) fn popular_builtin_cities() -> Vec<WeatherCityCandidate> {
    BUILTIN_CITIES
        .iter()
        .filter(|c| c.popular)
        .map(builtin_to_candidate)
        .collect()
}

/// Strip common Chinese administrative suffixes like "市", "特别行政区" when normalizing search terms.
pub(crate) fn normalize_city_query(raw: &str) -> String {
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

pub(super) fn clean_display_city_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(stripped) = trimmed.strip_suffix('市') {
        if stripped.chars().count() >= 2 {
            return stripped.to_string();
        }
    }
    trimmed.to_string()
}

pub(crate) fn match_builtin_cities(query: &str) -> Vec<(i64, WeatherCityCandidate)> {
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

pub(super) fn find_nearest_builtin_city(lat: f64, lon: f64) -> Option<(String, String)> {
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

pub(super) fn score_open_meteo_candidate(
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
