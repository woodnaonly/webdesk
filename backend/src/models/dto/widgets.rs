use std::collections::HashMap;

use serde::{Deserialize, Deserializer, Serialize};

use super::common::deserialize_lenient_u32;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TodoItem {
    pub id: String,
    pub text: String,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_date: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteItem {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    pub updated_at: String,
}

fn deserialize_optional_daily_history<'de, D>(
    deserializer: D,
) -> Result<Option<HashMap<String, u32>>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(transparent)]
    struct LenientU32(#[serde(deserialize_with = "deserialize_lenient_u32")] u32);

    let raw = Option::<HashMap<String, LenientU32>>::deserialize(deserializer)?;
    Ok(raw.map(|map| map.into_iter().map(|(k, v)| (k, v.0)).collect()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroState {
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub focus_minutes: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub short_break_minutes: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub long_break_minutes: u32,
    #[serde(deserialize_with = "deserialize_lenient_u32")]
    pub completed_count: u32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_optional_daily_history"
    )]
    pub daily_history: Option<HashMap<String, u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bound_todo_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_start_next: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notify_desktop: Option<bool>,
}

impl Default for PomodoroState {
    fn default() -> Self {
        Self {
            focus_minutes: 25,
            short_break_minutes: 5,
            long_break_minutes: 15,
            completed_count: 0,
            daily_history: None,
            bound_todo_id: None,
            auto_start_next: None,
            notify_desktop: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub enabled_ids: Vec<String>,
    #[serde(default)]
    pub disabled_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCoords {
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetData {
    #[serde(default)]
    pub todos: Vec<TodoItem>,
    #[serde(default)]
    pub notes: Vec<NoteItem>,
    #[serde(default = "default_weather_city")]
    pub weather_city: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weather_coords: Option<WeatherCoords>,
    #[serde(default)]
    pub pomodoro: PomodoroState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_profiles: Option<Vec<ExtensionProfile>>,
}

fn default_weather_city() -> String {
    "北京".to_string()
}

impl Default for WidgetData {
    fn default() -> Self {
        Self {
            todos: Vec::new(),
            notes: Vec::new(),
            weather_city: default_weather_city(),
            weather_coords: None,
            pomodoro: PomodoroState::default(),
            extension_profiles: None,
        }
    }
}
