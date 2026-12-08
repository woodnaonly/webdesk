use std::sync::Arc;

use axum::{routing::get, Json, Router};
use chrono::Utc;

use crate::models::{ApiResponse, AppState, HealthData};

pub mod ai;
pub mod auth;
pub mod config;
pub mod directory;
pub mod search;
pub mod share;
pub mod upload;
pub mod wallpaper;
pub mod widgets;

async fn health() -> Json<ApiResponse<HealthData>> {
    ApiResponse::ok(HealthData {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
        time: Utc::now().to_rfc3339(),
    })
}

pub fn api_router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/health", get(health))
        .merge(auth::router())
        .merge(config::router())
        .merge(upload::router())
        .merge(directory::router())
        .merge(search::router())
        .merge(wallpaper::router())
        .merge(widgets::router())
        .merge(ai::router())
        .merge(share::router())
}
