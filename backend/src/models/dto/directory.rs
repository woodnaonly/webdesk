use serde::{Deserialize, Serialize};

use super::{
    desktop::{DesktopPage, DockItem, SearchEngine, UserSettings},
    widgets::WidgetData,
};
use crate::models::entities::{DirectoryLinkRow, WallpaperFavoriteRow, WallpaperRow};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryCategory {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCategory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryCategoriesResponse {
    pub categories: Vec<DirectoryCategory>,
    pub roles: Vec<RoleCategory>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryLink {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub description: String,
    pub category_id: String,
    #[serde(default)]
    pub role_tag: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub bg_color: Option<String>,
    #[serde(default)]
    pub icon_text: Option<String>,
}

impl From<DirectoryLinkRow> for DirectoryLink {
    fn from(r: DirectoryLinkRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            url: r.url,
            description: r.description,
            category_id: r.category_id,
            role_tag: r.role_tag,
            icon: r.icon,
            bg_color: r.bg_color,
            icon_text: r.icon_text,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryLinksResponse {
    pub items: Vec<DirectoryLink>,
    pub total: i64,
    pub page: i64,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPresetsResponse {
    pub default_desktop_pages: Vec<DesktopPage>,
    pub default_dock: Vec<DockItem>,
    pub search_engines: Vec<SearchEngine>,
    pub default_settings: UserSettings,
    pub default_widget_data: WidgetData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperItem {
    pub id: String,
    pub category: String,
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub thumbnail: Option<String>,
    #[serde(default)]
    pub fallback_color: Option<String>,
    #[serde(default)]
    pub copyright: Option<String>,
}

impl From<WallpaperRow> for WallpaperItem {
    fn from(r: WallpaperRow) -> Self {
        Self {
            id: r.id,
            category: r.category,
            wallpaper_type: r.wallpaper_type,
            title: r.title,
            url: r.url,
            thumbnail: r.thumbnail,
            fallback_color: r.fallback_color,
            copyright: r.copyright,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperFavorite {
    pub id: String,
    pub wallpaper_id: Option<String>,
    #[serde(rename = "type")]
    pub wallpaper_type: String,
    pub url: String,
    pub thumbnail: Option<String>,
    pub title: String,
    pub created_at: String,
}

impl From<WallpaperFavoriteRow> for WallpaperFavorite {
    fn from(r: WallpaperFavoriteRow) -> Self {
        Self {
            id: r.id,
            wallpaper_id: r.wallpaper_id,
            wallpaper_type: r.wallpaper_type,
            url: r.url,
            thumbnail: r.thumbnail,
            title: r.title,
            created_at: r.created_at,
        }
    }
}
