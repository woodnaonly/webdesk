use std::{net::SocketAddr, path::Path};

use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};
use webdesk_backend::{build_router, config::AppConfig, init_app_state};

#[tokio::main]
async fn main() {
    if !Path::new(".env").exists() && Path::new("backend/.env").is_file() {
        let _ = dotenvy::from_path("backend/.env");
    } else {
        let _ = dotenvy::dotenv();
    }

    if std::env::args().any(|arg| arg == "--healthcheck") {
        let port = std::env::var("PORT")
            .ok()
            .and_then(|raw| raw.trim().parse::<u16>().ok())
            .filter(|&p| p > 0)
            .unwrap_or(3000);
        let ok = webdesk_backend::run_healthcheck_probe(port).await;
        std::process::exit(if ok { 0 } else { 1 });
    }

    tracing_subscriber::registry()
        .with(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "webdesk_backend=info,tower_http=info".into()),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = match AppConfig::try_from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            tracing::error!("{err}");
            std::process::exit(1);
        }
    };

    let bind_ip: std::net::IpAddr = config
        .host
        .trim()
        .trim_matches(['[', ']'])
        .parse()
        .unwrap_or_else(|err| {
            tracing::error!(host = %config.host, port = config.port, error = %err, "Invalid HOST IP address");
            std::process::exit(1);
        });
    let bind_addr = SocketAddr::new(bind_ip, config.port);

    let state = init_app_state(config).await.unwrap_or_else(|err| {
        tracing::error!(error = %err, "Failed to initialize application state");
        std::process::exit(1);
    });

    let app = build_router(state.clone());

    tracing::info!("WebDesk backend listening on http://{}", bind_addr);

    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .expect("failed to bind TCP listener");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    .expect("server error");

    tracing::info!("Stopping background maintenance tasks and closing SQLite pools...");
    state.shutdown().await;
    tracing::info!("WebDesk backend shut down cleanly.");
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C signal handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM signal handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {
            tracing::info!("Received Ctrl+C signal, initiating graceful shutdown...");
        }
        _ = terminate => {
            tracing::info!("Received SIGTERM signal, initiating graceful shutdown...");
        }
    }
}
