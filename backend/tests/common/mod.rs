#![allow(dead_code)]

use std::{net::SocketAddr, path::PathBuf, sync::Arc};

use axum::http::header;
use serde_json::{json, Value};
use webdesk_backend::{build_router, config::AppConfig, init_app_state, models::AppState};

/// Shared integration-test HTTP server with `ConnectInfo<SocketAddr>`, isolated temp storage,
/// and deterministic `state.shutdown().await` teardown.
pub struct TestServer {
    pub base_url: String,
    pub state: Arc<AppState>,
    pub upload_dir: PathBuf,
    pub temp_dir: PathBuf,
    server_handle: tokio::task::JoinHandle<()>,
    shut_down: bool,
}

impl TestServer {
    pub async fn spawn_default() -> Self {
        Self::spawn_with("webdesk-test", |_, _| {}).await
    }

    pub async fn spawn(cfg: AppConfig) -> Self {
        Self::spawn_from_config("webdesk-test", cfg).await
    }

    pub async fn spawn_with<F>(prefix: &str, configure: F) -> Self
    where
        F: FnOnce(&mut AppConfig, &PathBuf),
    {
        let temp_dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        let upload_dir = temp_dir.join("uploads");
        std::fs::create_dir_all(&upload_dir).expect("create test upload dir");

        let mut cfg = AppConfig {
            database_url: "sqlite::memory:".to_string(),
            upload_dir: upload_dir.to_string_lossy().to_string(),
            frontend_dist_dir: temp_dir
                .join("__nonexistent_dist__")
                .to_string_lossy()
                .to_string(),
            ..AppConfig::default()
        };
        configure(&mut cfg, &temp_dir);

        Self::start_with_dirs(cfg, temp_dir, upload_dir).await
    }

    pub async fn spawn_from_config(prefix: &str, mut cfg: AppConfig) -> Self {
        let temp_dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        let upload_dir = temp_dir.join("uploads");
        std::fs::create_dir_all(&upload_dir).expect("create test upload dir");

        if cfg.database_url.is_empty() || cfg.database_url == AppConfig::default().database_url {
            cfg.database_url = "sqlite::memory:".to_string();
        }
        cfg.upload_dir = upload_dir.to_string_lossy().to_string();
        if cfg.frontend_dist_dir.is_empty()
            || cfg.frontend_dist_dir == AppConfig::default().frontend_dist_dir
        {
            cfg.frontend_dist_dir = temp_dir
                .join("__nonexistent_dist__")
                .to_string_lossy()
                .to_string();
        }

        Self::start_with_dirs(cfg, temp_dir, upload_dir).await
    }

    async fn start_with_dirs(cfg: AppConfig, temp_dir: PathBuf, upload_dir: PathBuf) -> Self {
        let state = init_app_state(cfg).await.expect("init test app state");
        let app = build_router(Arc::clone(&state));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind random test port");
        let addr = listener.local_addr().expect("local addr");

        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });

        Self {
            base_url: format!("http://{addr}"),
            state,
            upload_dir,
            temp_dir,
            server_handle,
            shut_down: false,
        }
    }

    /// Gracefully stop the test HTTP server, shut down background cleanup tasks + SQLite pools,
    /// and remove temporary directories.
    pub async fn shutdown(mut self) {
        self.shut_down = true;
        self.server_handle.abort();
        self.state.shutdown().await;
        let _ = std::fs::remove_dir_all(&self.temp_dir);
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.server_handle.abort();
        if !self.shut_down {
            let state = Arc::clone(&self.state);
            let temp_dir = self.temp_dir.clone();
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn(async move {
                    state.shutdown().await;
                    let _ = std::fs::remove_dir_all(&temp_dir);
                });
                return;
            }
        }
        let _ = std::fs::remove_dir_all(&self.temp_dir);
    }
}

pub fn build_valid_png_bytes(width: u32, height: u32) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(24);
    bytes.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
    bytes.extend_from_slice(&13u32.to_be_bytes());
    bytes.extend_from_slice(b"IHDR");
    bytes.extend_from_slice(&width.to_be_bytes());
    bytes.extend_from_slice(&height.to_be_bytes());
    bytes
}

pub fn build_multipart_body(
    boundary: &str,
    purpose: Option<&str>,
    filename: &str,
    mime: &str,
    bytes: &[u8],
) -> Vec<u8> {
    let mut body = Vec::new();
    if let Some(p) = purpose {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\n{p}\r\n"
            )
            .as_bytes(),
        );
    }
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

pub async fn register_user(
    client: &reqwest::Client,
    base_url: &str,
    username: &str,
    email: &str,
) -> (String, String, String) {
    let res = client
        .post(format!("{base_url}/api/v1/auth/register"))
        .json(&json!({
            "username": username,
            "email": email,
            "password": "Password123!",
            "nickname": format!("Nick-{username}")
        }))
        .send()
        .await
        .expect("register request");
    assert_eq!(res.status(), 200);

    let set_cookie = res
        .headers()
        .get(header::SET_COOKIE)
        .expect("Set-Cookie header")
        .to_str()
        .expect("cookie utf8")
        .to_string();
    let cookie_pair = set_cookie
        .split(';')
        .next()
        .expect("cookie pair")
        .to_string();
    let body: Value = res.json().await.expect("register json");
    assert_eq!(body["code"], 0);

    let token = body["data"]["token"]
        .as_str()
        .expect("jwt token")
        .to_string();
    let user_id = body["data"]["user"]["id"]
        .as_str()
        .expect("user id")
        .to_string();
    (token, cookie_pair, user_id)
}
