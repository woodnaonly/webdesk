use std::env;

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub database_url: String,
    pub upload_dir: String,
    pub frontend_dist_dir: String,
    pub presets_path: String,
    pub jwt_secret: String,
    pub jwt_expires_days: i64,
    pub encryption_key: String,
    pub cookie_secure: bool,
    pub cors_origins: Vec<String>,
    pub ai_allow_local_base_url: bool,
}

impl AppConfig {
    pub fn from_env() -> Self {
        let host = env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
        let port = env::var("PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(3000);

        let database_url = env::var("DATABASE_URL")
            .unwrap_or_else(|_| "sqlite:data/webdesk.db?mode=rwc".to_string());

        let upload_dir = env::var("UPLOAD_DIR").unwrap_or_else(|_| "data/uploads".to_string());
        let frontend_dist_dir =
            env::var("FRONTEND_DIST_DIR").unwrap_or_else(|_| "../frontend/dist".to_string());
        let presets_path =
            env::var("PRESETS_PATH").unwrap_or_else(|_| "../docs/presets.json".to_string());

        let jwt_secret = env::var("JWT_SECRET")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "webdesk-dev-jwt-secret-change-in-production".to_string());

        let jwt_expires_days = env::var("JWT_EXPIRES_DAYS")
            .ok()
            .and_then(|v| v.parse::<i64>().ok())
            .filter(|&d| d > 0)
            .unwrap_or(7);

        let encryption_key = env::var("AI_ENCRYPTION_KEY")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                env::var("ENCRYPTION_KEY")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_else(|| "webdesk-dev-ai-encryption-key-change-in-production".to_string());

        let cookie_secure = env::var("COOKIE_SECURE")
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(false);

        let cors_raw = env::var("CORS_ORIGINS")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| env::var("CORS_ORIGIN").ok().filter(|s| !s.trim().is_empty()))
            .unwrap_or_else(|| "http://localhost:5173,http://127.0.0.1:5173".to_string());

        let cors_origins = cors_raw
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let ai_allow_local_base_url = env::var("AI_ALLOW_LOCAL_BASE_URL")
            .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "no"))
            .unwrap_or(true);

        Self {
            host,
            port,
            database_url,
            upload_dir,
            frontend_dist_dir,
            presets_path,
            jwt_secret,
            jwt_expires_days,
            encryption_key,
            cookie_secure,
            cors_origins,
            ai_allow_local_base_url,
        }
    }

    pub fn jwt_max_age_secs(&self) -> i64 {
        self.jwt_expires_days * 86_400
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 3000,
            database_url: "sqlite:data/webdesk.db?mode=rwc".to_string(),
            upload_dir: "data/uploads".to_string(),
            frontend_dist_dir: "../frontend/dist".to_string(),
            presets_path: "../docs/presets.json".to_string(),
            jwt_secret: "webdesk-dev-jwt-secret-change-in-production".to_string(),
            jwt_expires_days: 7,
            encryption_key: "webdesk-dev-ai-encryption-key-change-in-production".to_string(),
            cookie_secure: false,
            cors_origins: vec![
                "http://localhost:5173".to_string(),
                "http://127.0.0.1:5173".to_string(),
            ],
            ai_allow_local_base_url: true,
        }
    }
}
