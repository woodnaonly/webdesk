use std::env;

pub const DEFAULT_DEV_JWT_SECRET: &str = "webdesk-dev-jwt-secret-change-in-production";
pub const DEFAULT_DEV_ENCRYPTION_KEY: &str =
    "webdesk-dev-ai-encryption-key-change-in-production";
pub const DEFAULT_EXTENSION_ID: &str = "gcjapfhfjkajhphodmbapdfgafoodajg";

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub dev_mode: bool,
    pub database_url: String,
    pub upload_dir: String,
    pub frontend_dist_dir: String,
    pub presets_path: String,
    pub jwt_secret: String,
    pub jwt_expires_days: i64,
    pub encryption_key: String,
    pub cookie_secure: bool,
    pub cors_origins: Vec<String>,
    pub allowed_extension_ids: Vec<String>,
    pub ai_allow_local_base_url: bool,
    pub daily_hot_api_url: Option<String>,
}

fn parse_bool_env(name: &str, default_val: bool) -> bool {
    match env::var(name) {
        Ok(raw) => {
            let v = raw.trim().to_ascii_lowercase();
            if v.is_empty() {
                default_val
            } else if matches!(v.as_str(), "1" | "true" | "yes" | "on") {
                true
            } else if matches!(v.as_str(), "0" | "false" | "no" | "off") {
                false
            } else {
                tracing::warn!(env_var = name, value = %raw, default = default_val, "Invalid boolean env value, falling back to default");
                default_val
            }
        }
        Err(_) => default_val,
    }
}

pub fn is_loopback_host(host: &str) -> bool {
    matches!(
        host.trim().trim_matches(['[', ']']).to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

impl AppConfig {
    pub fn try_from_env() -> Result<Self, String> {
        let host = env::var("HOST")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "127.0.0.1".to_string());

        let port = match env::var("PORT") {
            Ok(raw) if !raw.trim().is_empty() => match raw.trim().parse::<u16>() {
                Ok(p) if p > 0 => p,
                _ => {
                    tracing::warn!(value = %raw, "Invalid PORT env value, falling back to 3000");
                    3000
                }
            },
            _ => 3000,
        };

        let dev_mode = parse_bool_env("DEV_MODE", false);

        let database_url = env::var("DATABASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "sqlite:data/webdesk.db?mode=rwc".to_string());

        let upload_dir = env::var("UPLOAD_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "data/uploads".to_string());
        let frontend_dist_dir = env::var("FRONTEND_DIST_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "../frontend/dist".to_string());
        let presets_path = env::var("PRESETS_PATH")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "../docs/presets.json".to_string());

        let jwt_secret_env = env::var("JWT_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let using_default_jwt = jwt_secret_env.is_none();
        let jwt_secret = jwt_secret_env.unwrap_or_else(|| DEFAULT_DEV_JWT_SECRET.to_string());

        let jwt_expires_days = match env::var("JWT_EXPIRES_DAYS") {
            Ok(raw) if !raw.trim().is_empty() => match raw.trim().parse::<i64>() {
                Ok(d) if d > 0 => d,
                _ => {
                    tracing::warn!(value = %raw, "Invalid JWT_EXPIRES_DAYS env value, falling back to 7");
                    7
                }
            },
            _ => 7,
        };

        let enc_key_env = env::var("AI_ENCRYPTION_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                env::var("ENCRYPTION_KEY")
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            });
        let using_default_enc = enc_key_env.is_none();
        let encryption_key =
            enc_key_env.unwrap_or_else(|| DEFAULT_DEV_ENCRYPTION_KEY.to_string());

        let cookie_secure = parse_bool_env("COOKIE_SECURE", false);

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

        let ext_ids_raw = env::var("ALLOWED_EXTENSION_IDS")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_EXTENSION_ID.to_string());

        let allowed_extension_ids = ext_ids_raw
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let ai_allow_local_base_url = parse_bool_env("AI_ALLOW_LOCAL_BASE_URL", false);

        let daily_hot_api_url = env::var("DAILY_HOT_API_URL")
            .ok()
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());

        let webdesk_env = env::var("WEBDESK_ENV").unwrap_or_default();
        let is_prod_env = matches!(
            webdesk_env.trim().to_ascii_lowercase().as_str(),
            "production" | "prod"
        );

        let cfg = Self {
            host,
            port,
            dev_mode,
            database_url,
            upload_dir,
            frontend_dist_dir,
            presets_path,
            jwt_secret,
            jwt_expires_days,
            encryption_key,
            cookie_secure,
            cors_origins,
            allowed_extension_ids,
            ai_allow_local_base_url,
            daily_hot_api_url,
        };

        if !cfg!(test) {
            cfg.validate_security(is_prod_env)?;
        }

        if using_default_jwt || cfg.jwt_secret == DEFAULT_DEV_JWT_SECRET {
            tracing::warn!(
                "Using default development JWT_SECRET; set a strong >=32-byte JWT_SECRET before exposing this server."
            );
        }
        if using_default_enc || cfg.encryption_key == DEFAULT_DEV_ENCRYPTION_KEY {
            tracing::warn!(
                "Using default development AI_ENCRYPTION_KEY; set a strong AI_ENCRYPTION_KEY before exposing this server."
            );
        }

        Ok(cfg)
    }

    pub fn from_env() -> Self {
        Self::try_from_env().unwrap_or_else(|err| {
            tracing::error!("{err}");
            panic!("{err}");
        })
    }

    /// Enforce production secret requirements when `DEV_MODE=false` and
    /// either `WEBDESK_ENV=production` or `HOST` binds to a non-loopback interface.
    pub fn validate_security(&self, is_production_env: bool) -> Result<(), String> {
        let requires_strict_secrets =
            !self.dev_mode && (is_production_env || !is_loopback_host(&self.host));

        if !requires_strict_secrets {
            return Ok(());
        }

        if self.jwt_secret.trim().is_empty()
            || self.jwt_secret == DEFAULT_DEV_JWT_SECRET
            || self.jwt_secret.len() < 32
        {
            return Err(
                "安全启动校验失败：生产或非本机监听模式下（DEV_MODE=false），必须设置长度不少于 32 字节的非默认 JWT_SECRET 环境变量"
                    .to_string(),
            );
        }

        if self.encryption_key.trim().is_empty()
            || self.encryption_key == DEFAULT_DEV_ENCRYPTION_KEY
        {
            return Err(
                "安全启动校验失败：生产或非本机监听模式下（DEV_MODE=false），必须设置非默认的 AI_ENCRYPTION_KEY 环境变量"
                    .to_string(),
            );
        }

        Ok(())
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
            dev_mode: false,
            database_url: "sqlite:data/webdesk.db?mode=rwc".to_string(),
            upload_dir: "data/uploads".to_string(),
            frontend_dist_dir: "../frontend/dist".to_string(),
            presets_path: "../docs/presets.json".to_string(),
            jwt_secret: DEFAULT_DEV_JWT_SECRET.to_string(),
            jwt_expires_days: 7,
            encryption_key: DEFAULT_DEV_ENCRYPTION_KEY.to_string(),
            cookie_secure: false,
            cors_origins: vec![
                "http://localhost:5173".to_string(),
                "http://127.0.0.1:5173".to_string(),
            ],
            allowed_extension_ids: vec![DEFAULT_EXTENSION_ID.to_string()],
            ai_allow_local_base_url: false,
            daily_hot_api_url: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_default_config_is_locked_down() {
        let cfg = AppConfig::default();
        assert!(!cfg.dev_mode);
        assert!(!cfg.ai_allow_local_base_url);
        assert_eq!(cfg.allowed_extension_ids, vec![DEFAULT_EXTENSION_ID]);
        // Loopback + non-production env passes validation for local dev ergonomics
        assert!(cfg.validate_security(false).is_ok());
    }

    #[test]
    fn test_production_or_non_loopback_rejects_default_or_short_secrets() {
        let mut cfg = AppConfig::default();
        // Production env on 127.0.0.1 with default secrets -> fail
        assert!(cfg.validate_security(true).is_err());

        // Non-loopback host 0.0.0.0 with default secrets -> fail
        cfg.host = "0.0.0.0".to_string();
        assert!(cfg.validate_security(false).is_err());

        // Short JWT secret (< 32 bytes) -> fail
        cfg.jwt_secret = "too-short-jwt-secret".to_string();
        cfg.encryption_key = "custom-strong-ai-encryption-key-2026".to_string();
        assert!(cfg.validate_security(false).is_err());

        // Valid >= 32-byte JWT secret + default encryption key -> fail
        cfg.jwt_secret = "0123456789abcdef0123456789abcdef-strong".to_string();
        cfg.encryption_key = DEFAULT_DEV_ENCRYPTION_KEY.to_string();
        assert!(cfg.validate_security(false).is_err());

        // Both strong -> pass
        cfg.encryption_key = "custom-strong-ai-encryption-key-2026".to_string();
        assert!(cfg.validate_security(false).is_ok());
        assert!(cfg.validate_security(true).is_ok());
    }
}
