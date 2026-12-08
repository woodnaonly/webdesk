use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    extract::{ConnectInfo, State},
    http::HeaderMap,
    Extension, Json,
};
use rand::seq::SliceRandom;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    error::{AppError, AppQuery, AppResult},
    middleware::auth::OptionalAuthUser,
    models::{ApiResponse, AppState},
    net_guard::{read_json_capped, DEFAULT_UPSTREAM_MAX_BYTES},
    utils::{extract_client_ip, normalize_rate_limit_ip},
};

const QUOTE_MEM_CACHE_TTL_SECS: i64 = 2 * 60;
const QUOTE_TIMEOUT_SECS: u64 = 3;
const QUOTE_RATE_LIMIT_PER_MIN: usize = 60;
const QUOTE_FORCE_REFRESH_RATE_LIMIT_PER_MIN: usize = 8;

#[derive(Debug, Deserialize)]
pub(crate) struct QuoteQuery {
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
    StaticQuote {
        cat: "i",
        text: "海内存知己，天涯若比邻。",
        from: "送杜少府之任蜀州",
        author: "王勃",
    },
    StaticQuote {
        cat: "i",
        text: "长风破浪会有时，直挂云帆济沧海。",
        from: "行路难·其一",
        author: "李白",
    },
    StaticQuote {
        cat: "i",
        text: "落霞与孤鹜齐飞，秋水共长天一色。",
        from: "滕王阁序",
        author: "王勃",
    },
    StaticQuote {
        cat: "i",
        text: "星垂平野阔，月涌大江流。",
        from: "旅夜书怀",
        author: "杜甫",
    },
    StaticQuote {
        cat: "i",
        text: "明月松间照，清泉石上流。",
        from: "山居秋暝",
        author: "王维",
    },
    StaticQuote {
        cat: "i",
        text: "行到水穷处，坐看云起时。",
        from: "终南别业",
        author: "王维",
    },
    StaticQuote {
        cat: "i",
        text: "采菊东篱下，悠然见南山。",
        from: "饮酒·其五",
        author: "陶渊明",
    },
    StaticQuote {
        cat: "i",
        text: "莫听穿林打叶声，何妨吟啸且徐行。",
        from: "定风波",
        author: "苏轼",
    },
    StaticQuote {
        cat: "i",
        text: "竹杖芒鞋轻胜马，谁怕？一蓑烟雨任平生。",
        from: "定风波",
        author: "苏轼",
    },
    StaticQuote {
        cat: "i",
        text: "人生如逆旅，我亦是行人。",
        from: "临江仙·送钱穆父",
        author: "苏轼",
    },
    StaticQuote {
        cat: "i",
        text: "清风徐来，水波不兴。",
        from: "赤壁赋",
        author: "苏轼",
    },
    StaticQuote {
        cat: "i",
        text: "人间有味是清欢。",
        from: "浣溪沙·细雨斜风作晓寒",
        author: "苏轼",
    },
    StaticQuote {
        cat: "i",
        text: "醉后不知天在水，满船清梦压星河。",
        from: "题龙阳县青草湖",
        author: "唐温如",
    },
    StaticQuote {
        cat: "i",
        text: "山重水复疑无路，柳暗花明又一村。",
        from: "游山西村",
        author: "陆游",
    },
    StaticQuote {
        cat: "i",
        text: "纸上得来终觉浅，绝知此事要躬行。",
        from: "冬夜读书示子聿",
        author: "陆游",
    },
    StaticQuote {
        cat: "i",
        text: "问渠那得清如许？为有源头活水来。",
        from: "观书有感",
        author: "朱熹",
    },
    StaticQuote {
        cat: "i",
        text: "欲穷千里目，更上一层楼。",
        from: "登鹳雀楼",
        author: "王之涣",
    },
    StaticQuote {
        cat: "i",
        text: "会当凌绝顶，一览众山小。",
        from: "望岳",
        author: "杜甫",
    },
    StaticQuote {
        cat: "i",
        text: "春风得意马蹄疾，一日看尽长安花。",
        from: "登科后",
        author: "孟郊",
    },
    StaticQuote {
        cat: "i",
        text: "青山一道同云雨，明月何曾是两乡。",
        from: "送柴侍御",
        author: "王昌龄",
    },
    StaticQuote {
        cat: "i",
        text: "晚来天欲雪，能饮一杯无？",
        from: "问刘十九",
        author: "白居易",
    },
    StaticQuote {
        cat: "i",
        text: "掬水月在手，弄花香满衣。",
        from: "春山夜月",
        author: "于良史",
    },
    StaticQuote {
        cat: "i",
        text: "云想衣裳花想容，春风拂槛露华浓。",
        from: "清平调·其一",
        author: "李白",
    },
    StaticQuote {
        cat: "i",
        text: "大鹏一日同风起，扶摇直上九万里。",
        from: "上李邕",
        author: "李白",
    },
    StaticQuote {
        cat: "k",
        text: "天行健，君子以自强不息；地势坤，君子以厚德载物。",
        from: "周易",
        author: "先秦诸子",
    },
    StaticQuote {
        cat: "k",
        text: "不积跬步，无以至千里；不积小流，无以成江海。",
        from: "劝学",
        author: "荀子",
    },
    StaticQuote {
        cat: "k",
        text: "知之者不如好之者，好之者不如乐之者。",
        from: "论语·雍也",
        author: "孔子",
    },
    StaticQuote {
        cat: "k",
        text: "博学之，审问之，慎思之，明辨之，笃行之。",
        from: "礼记·中庸",
        author: "子思",
    },
    StaticQuote {
        cat: "k",
        text: "吾生也有涯，而知也无涯。",
        from: "庄子·养生主",
        author: "庄子",
    },
    StaticQuote {
        cat: "k",
        text: "北冥有鱼，其名为鲲。鲲之大，不知其几千里也。",
        from: "庄子·逍遥游",
        author: "庄子",
    },
    StaticQuote {
        cat: "k",
        text: "千里之行，始于足下。",
        from: "道德经",
        author: "老子",
    },
    StaticQuote {
        cat: "k",
        text: "大音希声，大象无形。",
        from: "道德经",
        author: "老子",
    },
    StaticQuote {
        cat: "k",
        text: "上善若水。水善利万物而不争。",
        from: "道德经",
        author: "老子",
    },
    StaticQuote {
        cat: "k",
        text: "穷则独善其身，达则兼济天下。",
        from: "孟子·尽心上",
        author: "孟子",
    },
    StaticQuote {
        cat: "k",
        text: "不以物喜，不以己悲。",
        from: "岳阳楼记",
        author: "范仲淹",
    },
    StaticQuote {
        cat: "k",
        text: "非淡泊无以明志，非宁静无以致远。",
        from: "诫子书",
        author: "诸葛亮",
    },
    StaticQuote {
        cat: "k",
        text: "业精于勤，荒于嬉；行成于思，毁于随。",
        from: "进学解",
        author: "韩愈",
    },
    StaticQuote {
        cat: "k",
        text: "知行合一，致良知。",
        from: "传习录",
        author: "王阳明",
    },
    StaticQuote {
        cat: "d",
        text: "世界上只有一种真正的英雄主义，那就是认清生活的真相后依然热爱生活。",
        from: "米开朗琪罗传",
        author: "罗曼·罗兰",
    },
    StaticQuote {
        cat: "d",
        text: "我们都在阴沟里，但仍有人仰望星空。",
        from: "温夫人的扇子",
        author: "奥斯卡·王尔德",
    },
    StaticQuote {
        cat: "d",
        text: "凡是过往，皆为序章。",
        from: "暴风雨",
        author: "莎士比亚",
    },
    StaticQuote {
        cat: "d",
        text: "未经审视的人生是不值得过的。",
        from: "申辩篇",
        author: "苏格拉底",
    },
    StaticQuote {
        cat: "d",
        text: "万物皆有裂痕，那是光照进来的地方。",
        from: "Anthem",
        author: "莱昂纳德·科恩",
    },
    StaticQuote {
        cat: "d",
        text: "生活不是等待暴风雨过去，而是学会在雨中翩翩起舞。",
        from: "散文集",
        author: "维维安·格林",
    },
    StaticQuote {
        cat: "d",
        text: "满地都是六便士，他却抬头看见了月亮。",
        from: "月亮与六便士",
        author: "毛姆",
    },
    StaticQuote {
        cat: "d",
        text: "岁月不饶人，我亦未曾饶过岁月。",
        from: "云雀叫了一整天",
        author: "木心",
    },
    StaticQuote {
        cat: "d",
        text: "一个人可以被毁灭，但不能被打败。",
        from: "老人与海",
        author: "海明威",
    },
    StaticQuote {
        cat: "d",
        text: "把每一天当作生命的最后一天来过，总有一天你会是对的。",
        from: "斯坦福演讲",
        author: "史蒂夫·乔布斯",
    },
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
        let filtered: Vec<&StaticQuote> = STATIC_QUOTES.iter().filter(|q| q.cat == cat).collect();
        if let Some(chosen) = filtered.choose(&mut rng) {
            return QuoteResponse {
                text: chosen.text.to_string(),
                from: chosen.from.to_string(),
                author: chosen.author.to_string(),
            };
        }
    }

    let chosen = STATIC_QUOTES.choose(&mut rng).unwrap_or(&STATIC_QUOTES[0]);
    QuoteResponse {
        text: chosen.text.to_string(),
        from: chosen.from.to_string(),
        author: chosen.author.to_string(),
    }
}

pub(crate) async fn get_daily_quote(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
    AppQuery(params): AppQuery<QuoteQuery>,
) -> AppResult<Json<ApiResponse<QuoteResponse>>> {
    let client_ip = extract_client_ip(
        &req_headers,
        conn.map(|Extension(ConnectInfo(a))| a),
        &state.config,
    );
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    if !state
        .check_rate_limit(
            format!("widget_quote:{rate_ip}"),
            Duration::from_secs(60),
            QUOTE_RATE_LIMIT_PER_MIN,
        )
        .await
    {
        tracing::warn!(
            event = "widgets.quote.rate_limited",
            client_ip = %client_ip,
            "Daily quote widget rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "每日一言请求过于频繁，请稍后再试".to_string(),
        ));
    }

    if params.refresh.unwrap_or(false) {
        let refresh_subject = match maybe_user.as_ref() {
            Some(u) => format!("user:{}", u.user_id),
            None => format!("ip:{rate_ip}"),
        };
        if !state
            .check_rate_limit(
                format!("widget_refresh:quote:{refresh_subject}"),
                Duration::from_secs(60),
                QUOTE_FORCE_REFRESH_RATE_LIMIT_PER_MIN,
            )
            .await
        {
            tracing::warn!(
                event = "widgets.quote.force_refresh_rate_limited",
                subject = %refresh_subject,
                "Daily quote force refresh rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "每日一言强制刷新过于频繁，请稍后再试".to_string(),
            ));
        }
    }

    let hitokoto_cat = normalize_quote_category(params.category.as_deref());
    let force_refresh = params.refresh.unwrap_or(false) && maybe_user.is_some();
    let cache_key = format!("quote:v1:{}", hitokoto_cat.unwrap_or("all"));

    if !force_refresh {
        if let Some(val) = state.mem_cache_get(&cache_key).await {
            if let Ok(cached) = serde_json::from_value::<QuoteResponse>(val) {
                return Ok(ApiResponse::ok(cached));
            }
        }
    }

    let flight_lock = state.acquire_singleflight(&cache_key);
    let _flight_guard = flight_lock.lock().await;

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
            if let Ok(body) = read_json_capped::<Value>(resp, DEFAULT_UPSTREAM_MAX_BYTES).await {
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
    fn static_quotes_library_has_at_least_40_entries_and_returns_valid_quotes() {
        assert!(
            STATIC_QUOTES.len() >= 40,
            "expected >= 40 curated fallback quotes, got {}",
            STATIC_QUOTES.len()
        );
        for cat in [
            None,
            Some("poetry"),
            Some("philosophy"),
            Some("literature"),
            Some("unknown"),
        ] {
            let q = pick_fallback_quote(cat);
            assert!(!q.text.is_empty());
            assert!(!q.from.is_empty());
            assert!(!q.author.is_empty());
        }
    }
}
