use std::{fs, path::Path};

use serde::{Deserialize, Serialize};

use super::dto::{
    default_active_engine_id, DesktopConfig, DesktopItem, DesktopPage, DirectoryCategory,
    DirectoryLink, DockItem, RoleCategory, SearchEngine, UserSettings, WallpaperItem, WidgetData,
};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetsFile {
    #[serde(default)]
    pub search_engines: Vec<SearchEngine>,
    #[serde(default)]
    pub categories: Vec<DirectoryCategory>,
    #[serde(default)]
    pub roles: Option<Vec<RoleCategory>>,
    #[serde(default)]
    pub directory_links: Vec<DirectoryLink>,
    #[serde(default)]
    pub default_desktop_pages: Vec<DesktopPage>,
    #[serde(default)]
    pub default_dock: Vec<DockItem>,
    #[serde(default)]
    pub default_settings: Option<UserSettings>,
    #[serde(default)]
    pub default_widget_data: Option<WidgetData>,
    #[serde(default)]
    pub solid_wallpapers: Vec<WallpaperItem>,
    #[serde(default)]
    pub curated_wallpapers: Vec<WallpaperItem>,
}

/// Attempt to load and parse `docs/presets.json` from the configured path or standard relative/container paths.
pub fn load_presets_file(presets_path: &str) -> Option<PresetsFile> {
    let candidates = [
        presets_path,
        "../docs/presets.json",
        "docs/presets.json",
        "/docs/presets.json",
    ];
    for candidate in candidates {
        if Path::new(candidate).is_file() {
            if let Ok(raw) = fs::read_to_string(candidate) {
                if let Ok(parsed) = serde_json::from_str::<PresetsFile>(&raw) {
                    return Some(parsed);
                }
            }
        }
    }
    None
}

pub fn default_user_settings_from_presets(presets: &PresetsFile) -> UserSettings {
    presets.default_settings.clone().unwrap_or_default()
}

pub fn default_desktop_config_from_presets(presets: &PresetsFile) -> DesktopConfig {
    let active_engine_id = presets
        .search_engines
        .iter()
        .find(|e| e.default_active == Some(true) || e.enabled)
        .map(|e| e.id.clone())
        .unwrap_or_else(default_active_engine_id);

    DesktopConfig {
        pages: if presets.default_desktop_pages.is_empty() {
            fallback_default_pages()
        } else {
            presets.default_desktop_pages.clone()
        },
        dock: if presets.default_dock.is_empty() {
            fallback_default_dock()
        } else {
            presets.default_dock.clone()
        },
        search_engines: if presets.search_engines.is_empty() {
            fallback_search_engines()
        } else {
            presets.search_engines.clone()
        },
        active_engine_id,
        search_history: Vec::new(),
        settings: presets.default_settings.clone().unwrap_or_default(),
        favorite_wallpapers: Vec::new(),
        widget_data: presets.default_widget_data.clone().unwrap_or_default(),
        extra: None,
    }
}

pub fn default_pages_and_dock_from_presets(
    presets: &PresetsFile,
) -> (Vec<DesktopPage>, Vec<DockItem>) {
    let pages = if presets.default_desktop_pages.is_empty() {
        fallback_default_pages()
    } else {
        presets.default_desktop_pages.clone()
    };
    let dock = if presets.default_dock.is_empty() {
        fallback_default_dock()
    } else {
        presets.default_dock.clone()
    };
    (pages, dock)
}

pub fn default_user_settings(presets_path: &str) -> UserSettings {
    load_presets_file(presets_path)
        .map(|p| default_user_settings_from_presets(&p))
        .unwrap_or_default()
}

/// Build the default `DesktopConfig`, preferring `docs/presets.json` when available
/// and falling back gracefully to built-in defaults.
pub fn default_desktop_config(presets_path: &str) -> DesktopConfig {
    if let Some(presets) = load_presets_file(presets_path) {
        return default_desktop_config_from_presets(&presets);
    }

    default_desktop_config_from_presets(&PresetsFile::default())
}

pub fn default_pages_and_dock(presets_path: &str) -> (Vec<DesktopPage>, Vec<DockItem>) {
    if let Some(presets) = load_presets_file(presets_path) {
        return default_pages_and_dock_from_presets(&presets);
    }
    (fallback_default_pages(), fallback_default_dock())
}

fn fallback_default_pages() -> Vec<DesktopPage> {
    vec![DesktopPage {
        id: "page-1".to_string(),
        name: "主页".to_string(),
        pinned: None,
        items: vec![
            DesktopItem {
                id: "item-bilibili".to_string(),
                item_type: "link".to_string(),
                name: "哔哩哔哩".to_string(),
                size: "1x1".to_string(),
                url: Some("https://www.bilibili.com".to_string()),
                icon: Some("https://www.bilibili.com/favicon.ico".to_string()),
                icon_text: Some("B站".to_string()),
                bg_color: Some("#FB7299".to_string()),
                description: Some("国内知名的视频弹幕网站".to_string()),
                children: None,
                widget_type: None,
                action: None,
                config: None,
                shell: None,
            },
            DesktopItem {
                id: "item-zhihu".to_string(),
                item_type: "link".to_string(),
                name: "知乎".to_string(),
                size: "1x1".to_string(),
                url: Some("https://www.zhihu.com".to_string()),
                icon: Some("https://static.zhihu.com/heifetz/favicon.ico".to_string()),
                icon_text: Some("知".to_string()),
                bg_color: Some("#0066FF".to_string()),
                description: Some("有问题，就会有答案".to_string()),
                children: None,
                widget_type: None,
                action: None,
                config: None,
                shell: None,
            },
            DesktopItem {
                id: "item-ai-chat".to_string(),
                item_type: "tool".to_string(),
                name: "AI助手".to_string(),
                size: "2x2".to_string(),
                url: None,
                icon: None,
                icon_text: Some("AI".to_string()),
                bg_color: Some("#6366F1".to_string()),
                description: Some("快捷 AI 对话助手".to_string()),
                children: None,
                widget_type: None,
                action: Some("ai-chat".to_string()),
                config: None,
                shell: None,
            },
            DesktopItem {
                id: "item-settings".to_string(),
                item_type: "system".to_string(),
                name: "设置".to_string(),
                size: "1x1".to_string(),
                url: None,
                icon: None,
                icon_text: Some("设".to_string()),
                bg_color: Some("#64748B".to_string()),
                description: Some("桌面与账号设置".to_string()),
                children: None,
                widget_type: None,
                action: Some("settings".to_string()),
                config: None,
                shell: None,
            },
            DesktopItem {
                id: "item-add-icon".to_string(),
                item_type: "system".to_string(),
                name: "添加图标".to_string(),
                size: "1x1".to_string(),
                url: None,
                icon: None,
                icon_text: Some("+".to_string()),
                bg_color: Some("#3B82F6".to_string()),
                description: Some("添加新网站或组件".to_string()),
                children: None,
                widget_type: None,
                action: Some("add-icon".to_string()),
                config: None,
                shell: None,
            },
        ],
    }]
}

fn fallback_default_dock() -> Vec<DockItem> {
    vec![
        DockItem {
            id: "dock-bilibili".to_string(),
            item_type: "link".to_string(),
            name: "哔哩哔哩".to_string(),
            url: Some("https://www.bilibili.com".to_string()),
            icon: Some("https://www.bilibili.com/favicon.ico".to_string()),
            icon_text: Some("B站".to_string()),
            bg_color: Some("#FB7299".to_string()),
            action: None,
        },
        DockItem {
            id: "dock-ai".to_string(),
            item_type: "tool".to_string(),
            name: "AI助手".to_string(),
            url: None,
            icon: None,
            icon_text: Some("AI".to_string()),
            bg_color: Some("#6366F1".to_string()),
            action: Some("ai-chat".to_string()),
        },
        DockItem {
            id: "dock-settings".to_string(),
            item_type: "system".to_string(),
            name: "设置".to_string(),
            url: None,
            icon: None,
            icon_text: Some("设".to_string()),
            bg_color: Some("#64748B".to_string()),
            action: Some("settings".to_string()),
        },
    ]
}

fn fallback_search_engines() -> Vec<SearchEngine> {
    vec![
        SearchEngine {
            id: "baidu".to_string(),
            name: "百度".to_string(),
            url: "https://www.baidu.com/s?wd={query}".to_string(),
            icon: Some("https://www.baidu.com/favicon.ico".to_string()),
            enabled: true,
            default_active: Some(true),
            is_custom: Some(false),
        },
        SearchEngine {
            id: "google".to_string(),
            name: "Google".to_string(),
            url: "https://www.google.com/search?q={query}".to_string(),
            icon: Some("https://www.google.com/favicon.ico".to_string()),
            enabled: true,
            default_active: Some(false),
            is_custom: Some(false),
        },
        SearchEngine {
            id: "bing".to_string(),
            name: "必应".to_string(),
            url: "https://cn.bing.com/search?q={query}".to_string(),
            icon: Some("https://cn.bing.com/favicon.ico".to_string()),
            enabled: true,
            default_active: Some(false),
            is_custom: Some(false),
        },
    ]
}
