use std::sync::Arc;

use axum::{routing::get, Router};

use crate::models::AppState;

pub mod hotlist;
pub mod quote;
pub mod rss;
pub mod weather;

pub use hotlist::*;
pub use quote::*;
pub use rss::*;
pub use weather::*;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/widgets/weather", get(weather::get_weather))
        .route(
            "/widgets/weather/cities",
            get(weather::search_weather_cities),
        )
        .route("/widgets/hot", get(hotlist::get_hot_list))
        .route("/widgets/rss", get(rss::get_rss_feed))
        .route("/widgets/quote", get(quote::get_daily_quote))
}
