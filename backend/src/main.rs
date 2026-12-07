use std::{net::SocketAddr, sync::Arc};

use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};
use webdesk_backend::{build_router, config::AppConfig, db, models::AppState, seed};

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();

    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "webdesk_backend=info,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = AppConfig::from_env();
    let pool = db::init_db(&config.database_url)
        .await
        .expect("failed to initialize SQLite database");

    seed::seed_if_needed(&pool, &config.presets_path)
        .await
        .expect("failed to seed preset database records");

    if let Err(err) = std::fs::create_dir_all(&config.upload_dir) {
        tracing::warn!(error = %err, dir = %config.upload_dir, "Failed to create upload directory");
    }

    let bind_addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .expect("invalid HOST:PORT address");

    let state = Arc::new(AppState::new(pool, config));

    let app = build_router(state);

    tracing::info!("WebDesk backend listening on http://{}", bind_addr);

    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app)
        .await
        .expect("server error");
}
