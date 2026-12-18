use std::{env, fmt, net::IpAddr, path::Path};

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub use crate::infra::ip_net::{
    default_trusted_proxies, parse_trusted_proxies, parse_trusted_proxies_strict, IpNet,
};

pub const DEFAULT_DEV_JWT_SECRET: &str = "webdesk-dev-jwt-secret-change-in-production";
pub const DEFAULT_EXTENSION_ID: &str = "gcjapfhfjkajhphodmbapdfgafoodajg";
pub const DEFAULT_MAX_UPLOAD_QUOTA_MB: u64 = 100;
pub const DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN: usize = 20;
pub const DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN: usize = 60;
pub const DEFAULT_ARGON2_MAX_CONCURRENCY: usize = 6;
pub const DEFAULT_ALLOW_REGISTRATION: bool = true;
pub const DEFAULT_REGISTRATION_MODE: RegistrationMode = RegistrationMode::Open;
pub const DEFAULT_SHARE_REQUIRE_AUTH: bool = false;
pub const DEFAULT_DIRECTORY_PROXY_REQUIRE_AUTH: bool = false;
pub const MIN_JWT_EXPIRES_DAYS: i64 = 1;
pub const DEFAULT_JWT_EXPIRES_DAYS: i64 = 30;
pub const MAX_JWT_EXPIRES_DAYS: i64 = 365;
pub const MIN_METRICS_TOKEN_BYTES: usize = 32;

const WEAK_PLACEHOLDER_PATTERNS: &[&str] = &[
    "replace_with_",
    "replace-with-",
    "<replace",
    "changeme",
    "change-me",
    "change_me",
    "change-in-production",
    "change_in_production",
    "your-secret",
    "your_secret",
    "placeholder",
    "example-secret",
    "example_secret",
    "insecure-default",
    "dummy-secret",
];

/// Detect well-known public template / placeholder secrets that must never be accepted as real credentials.
pub fn is_weak_placeholder_secret(secret: &str) -> bool {
    let lower = secret.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    WEAK_PLACEHOLDER_PATTERNS
        .iter()
        .any(|pat| lower.contains(pat))
}

/// Three-state site registration mode (`open` | `invite_only` | `closed`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegistrationMode {
    #[default]
    Open,
    InviteOnly,
    Closed,
}

impl RegistrationMode {
    pub fn parse_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "open" => Some(Self::Open),
            "invite_only" => Some(Self::InviteOnly),
            "closed" => Some(Self::Closed),
            _ => None,
        }
    }

    pub fn from_allow_registration(allow: bool) -> Self {
        if allow {
            Self::Open
        } else {
            Self::Closed
        }
    }

    pub fn allows_registration(self) -> bool {
        !matches!(self, Self::Closed)
    }

    pub fn requires_invite_code(self) -> bool {
        matches!(self, Self::InviteOnly)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::InviteOnly => "invite_only",
            Self::Closed => "closed",
        }
    }
}

#[derive(Clone)]
pub struct AppConfig {
    pub host: String,
    pub port: u16,
    pub environment: String,
    pub dev_mode: bool,
    pub database_url: String,
    pub upload_dir: String,
    pub frontend_dist_dir: String,
    pub presets_path: String,
    pub jwt_secret: Zeroizing<String>,
    pub jwt_secret_previous: Option<Zeroizing<String>>,
    pub jwt_expires_days: i64,
    pub cookie_secure: bool,
    pub cors_origins: Vec<String>,
    pub allowed_extension_ids: Vec<String>,
    pub registration_mode: RegistrationMode,
    pub allow_registration: bool,
    pub max_users: Option<u64>,
    pub share_require_auth: bool,
    pub directory_proxy_require_auth: bool,
    pub daily_hot_api_url: Option<String>,
    pub trust_proxy_headers: bool,
    pub trusted_proxies: Vec<IpNet>,
    pub max_upload_quota_mb: u64,
    pub upload_rate_limit_per_min: usize,
    pub directory_proxy_rate_limit_per_min: usize,
    pub argon2_max_concurrency: usize,
    pub log_format: String,
    pub metrics_token: Option<Zeroizing<String>>,
    pub admin_users: Vec<String>,
}

impl fmt::Debug for AppConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AppConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("environment", &self.environment)
            .field("dev_mode", &self.dev_mode)
            .field("database_url", &self.database_url)
            .field("upload_dir", &self.upload_dir)
            .field("frontend_dist_dir", &self.frontend_dist_dir)
            .field("presets_path", &self.presets_path)
            .field("jwt_secret", &"[REDACTED]")
            .field(
                "jwt_secret_previous",
                &self.jwt_secret_previous.as_ref().map(|_| "[REDACTED]"),
            )
            .field("jwt_expires_days", &self.jwt_expires_days)
            .field("cookie_secure", &self.cookie_secure)
            .field("cors_origins", &self.cors_origins)
            .field("allowed_extension_ids", &self.allowed_extension_ids)
            .field("registration_mode", &self.registration_mode)
            .field("allow_registration", &self.allow_registration)
            .field("max_users", &self.max_users)
            .field("share_require_auth", &self.share_require_auth)
            .field(
                "directory_proxy_require_auth",
                &self.directory_proxy_require_auth,
            )
            .field("daily_hot_api_url", &self.daily_hot_api_url)
            .field("trust_proxy_headers", &self.trust_proxy_headers)
            .field("trusted_proxies", &self.trusted_proxies)
            .field("max_upload_quota_mb", &self.max_upload_quota_mb)
            .field("upload_rate_limit_per_min", &self.upload_rate_limit_per_min)
            .field(
                "directory_proxy_rate_limit_per_min",
                &self.directory_proxy_rate_limit_per_min,
            )
            .field("argon2_max_concurrency", &self.argon2_max_concurrency)
            .field("log_format", &self.log_format)
            .field(
                "metrics_token",
                &self.metrics_token.as_ref().map(|_| "[REDACTED]"),
            )
            .field("admin_users", &self.admin_users)
            .finish()
    }
}

fn read_secret_from_env_or_file<F>(
    get_var: &F,
    direct_names: &[&str],
    file_var_name: &str,
) -> Result<Option<Zeroizing<String>>, String>
where
    F: Fn(&str) -> Option<String>,
{
    for name in direct_names {
        if let Some(val) = get_var(name)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return Ok(Some(Zeroizing::new(val)));
        }
    }

    if let Some(file_path) = get_var(file_var_name)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        let content = Zeroizing::new(std::fs::read_to_string(&file_path).map_err(|err| {
            format!(
                "安全启动校验失败：无法读取 {file_var_name} 指定的密钥文件（{file_path}）: {err}"
            )
        })?);
        let trimmed = content.trim().to_string();
        if trimmed.is_empty() {
            return Err(format!(
                "安全启动校验失败：{file_var_name} 指定的密钥文件内容为空（{file_path}）"
            ));
        }
        return Ok(Some(Zeroizing::new(trimmed)));
    }

    Ok(None)
}

fn parse_bool_strict<F>(
    get_var: &F,
    name: &str,
    default_val: bool,
    fail_fast: bool,
) -> Result<bool, String>
where
    F: Fn(&str) -> Option<String>,
{
    match get_var(name) {
        Some(raw) => {
            let v = raw.trim().to_ascii_lowercase();
            if v.is_empty() {
                Ok(default_val)
            } else if matches!(v.as_str(), "1" | "true" | "yes" | "on") {
                Ok(true)
            } else if matches!(v.as_str(), "0" | "false" | "no" | "off") {
                Ok(false)
            } else if fail_fast {
                Err(format!(
                    "安全启动校验失败：环境变量 {name} 的布尔值无效（{raw:?}），请使用 true/false 或 1/0"
                ))
            } else {
                tracing::warn!(env_var = name, value = %raw, default = default_val, "Invalid boolean env value, falling back to default");
                Ok(default_val)
            }
        }
        None => Ok(default_val),
    }
}

fn normalize_and_validate_cors_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("CORS_ORIGINS 包含空项".to_string());
    }
    if trimmed == "*" {
        return Ok("*".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| {
        format!("安全启动校验失败：CORS_ORIGINS 包含格式非法的源地址 \"{raw}\"，必须为 http:// 或 https:// 协议的合法 Origin")
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!(
            "安全启动校验失败：CORS_ORIGINS 仅支持 http:// 或 https:// 协议（非法值：\"{raw}\"）"
        ));
    }
    if parsed.host_str().is_none() {
        return Err(format!(
            "安全启动校验失败：CORS_ORIGINS 缺少有效主机名（非法值：\"{raw}\"）"
        ));
    }
    if parsed.query().is_some()
        || parsed.fragment().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err(format!(
            "安全启动校验失败：CORS_ORIGINS 不能包含路径、查询参数、锚点或凭据（非法值：\"{raw}\"）"
        ));
    }
    Ok(parsed.origin().ascii_serialization())
}

pub fn is_loopback_host(host: &str) -> bool {
    let h = host
        .trim()
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") {
        return true;
    }
    h.parse::<IpAddr>()
        .map(|ip| match ip {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => {
                v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
            }
        })
        .unwrap_or(false)
}

/// Resolve default relative path across working directories (`backend/` vs workspace root).
pub fn resolve_default_path(primary: &str, root_fallback: &str) -> String {
    if !Path::new(primary).exists() && Path::new(root_fallback).exists() {
        root_fallback.to_string()
    } else {
        primary.to_string()
    }
}

impl AppConfig {
    pub fn try_from_env() -> Result<Self, String> {
        Self::try_from_lookup(|name| env::var(name).ok())
    }

    pub fn try_from_lookup<F>(get_var: F) -> Result<Self, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        let raw_host = get_var("HOST")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let host = if raw_host.eq_ignore_ascii_case("localhost") {
            "127.0.0.1".to_string()
        } else {
            raw_host
        };

        let webdesk_env = get_var("WEBDESK_ENV").unwrap_or_default();
        let is_prod_env = matches!(
            webdesk_env.trim().to_ascii_lowercase().as_str(),
            "production" | "prod"
        );

        // Parse TRUST_PROXY_HEADERS up front so `strict_env` stays 100% consistent with `validate_security`
        // (loopback behind a reverse proxy with TRUST_PROXY_HEADERS=true is treated as a strict deployment).
        let preliminary_strict = is_prod_env || !is_loopback_host(&host);
        let trust_proxy_headers =
            parse_bool_strict(&get_var, "TRUST_PROXY_HEADERS", false, preliminary_strict)?;
        let strict_env = is_prod_env || !is_loopback_host(&host) || trust_proxy_headers;

        let port = match get_var("PORT") {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<u16>() {
                Ok(p) if p > 0 => p,
                _ if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：PORT 环境变量值无效（{raw:?}），必须为 1..=65535 整数"
                    ));
                }
                _ => {
                    tracing::warn!(value = %raw, "Invalid PORT env value, falling back to 3000");
                    3000
                }
            },
            _ => 3000,
        };

        let dev_mode = parse_bool_strict(&get_var, "DEV_MODE", false, strict_env)?;

        let database_url = get_var("DATABASE_URL")
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "sqlite:data/webdesk.db?mode=rwc".to_string());

        let upload_dir = get_var("UPLOAD_DIR")
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "data/uploads".to_string());
        let frontend_dist_dir = get_var("FRONTEND_DIST_DIR")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| resolve_default_path("../frontend/dist", "frontend/dist"));
        let presets_path = get_var("PRESETS_PATH")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| resolve_default_path("../docs/presets.json", "docs/presets.json"));

        let jwt_secret_env =
            read_secret_from_env_or_file(&get_var, &["JWT_SECRET"], "JWT_SECRET_FILE")?;
        let using_default_jwt = jwt_secret_env.is_none();
        let jwt_secret =
            jwt_secret_env.unwrap_or_else(|| Zeroizing::new(DEFAULT_DEV_JWT_SECRET.to_string()));
        let jwt_secret_previous = read_secret_from_env_or_file(
            &get_var,
            &["JWT_SECRET_PREVIOUS"],
            "JWT_SECRET_PREVIOUS_FILE",
        )?
        .filter(|prev| prev.as_str() != jwt_secret.as_str());

        let jwt_expires_days = match get_var("JWT_EXPIRES_DAYS") {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<i64>() {
                Ok(d) if (MIN_JWT_EXPIRES_DAYS..=MAX_JWT_EXPIRES_DAYS).contains(&d) => d,
                Ok(d) if d > MAX_JWT_EXPIRES_DAYS => {
                    tracing::warn!(
                        value = d,
                        max = MAX_JWT_EXPIRES_DAYS,
                        "JWT_EXPIRES_DAYS exceeds maximum bound, clamping to 365 days"
                    );
                    MAX_JWT_EXPIRES_DAYS
                }
                _ if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：JWT_EXPIRES_DAYS 环境变量值无效（{raw:?}），必须为正整数"
                    ));
                }
                _ => {
                    tracing::warn!(
                        value = %raw,
                        default = DEFAULT_JWT_EXPIRES_DAYS,
                        "Invalid JWT_EXPIRES_DAYS env value, falling back to default"
                    );
                    DEFAULT_JWT_EXPIRES_DAYS
                }
            },
            _ => DEFAULT_JWT_EXPIRES_DAYS,
        };

        let cookie_secure = parse_bool_strict(&get_var, "COOKIE_SECURE", false, strict_env)?;

        // Distinguish unset (`None` -> default local dev origins) from explicit empty (`Some("")` -> `vec![]`)
        let mut cors_origins = Vec::new();
        match get_var("CORS_ORIGINS").or_else(|| get_var("CORS_ORIGIN")) {
            None => {
                cors_origins.push("http://localhost:5173".to_string());
                cors_origins.push("http://127.0.0.1:5173".to_string());
            }
            Some(cors_raw) => {
                for token in cors_raw.split(',') {
                    let trimmed = token.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let normalized = normalize_and_validate_cors_origin(trimmed)?;
                    if !cors_origins.contains(&normalized) {
                        cors_origins.push(normalized);
                    }
                }
            }
        }

        // Distinguish unset (`None` -> default official extension ID) from explicit empty (`Some("")` -> `vec![]`, disables extensions)
        let allowed_extension_ids: Vec<String> = match get_var("ALLOWED_EXTENSION_IDS") {
            None => vec![DEFAULT_EXTENSION_ID.to_string()],
            Some(ext_ids_raw) => ext_ids_raw
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect(),
        };
        if strict_env {
            for ext_id in &allowed_extension_ids {
                if !crate::is_valid_extension_id_token(ext_id) {
                    return Err(format!(
                        "安全启动校验失败：ALLOWED_EXTENSION_IDS 包含非法扩展 ID（{ext_id:?}）"
                    ));
                }
            }
        }

        let registration_mode = match get_var("REGISTRATION_MODE") {
            Some(raw) if !raw.trim().is_empty() => match RegistrationMode::parse_str(&raw) {
                Some(mode) => mode,
                None if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：REGISTRATION_MODE 环境变量值无效（{raw:?}），仅支持 open、invite_only 或 closed"
                    ));
                }
                None => {
                    let fallback_allow = parse_bool_strict(
                        &get_var,
                        "ALLOW_REGISTRATION",
                        DEFAULT_ALLOW_REGISTRATION,
                        strict_env,
                    )?;
                    let fallback = RegistrationMode::from_allow_registration(fallback_allow);
                    tracing::warn!(
                        value = %raw,
                        fallback = fallback.as_str(),
                        "Invalid REGISTRATION_MODE env value, falling back"
                    );
                    fallback
                }
            },
            _ => {
                let legacy_allow = parse_bool_strict(
                    &get_var,
                    "ALLOW_REGISTRATION",
                    DEFAULT_ALLOW_REGISTRATION,
                    strict_env,
                )?;
                RegistrationMode::from_allow_registration(legacy_allow)
            }
        };
        let allow_registration = registration_mode.allows_registration();

        let max_users = match get_var("MAX_USERS") {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<u64>() {
                Ok(n) => Some(n),
                Err(_) if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：MAX_USERS 环境变量值无效（{raw:?}），必须为非负整数"
                    ));
                }
                Err(_) => {
                    tracing::warn!(value = %raw, "Invalid MAX_USERS env value, ignoring user cap");
                    None
                }
            },
            _ => None,
        };

        let share_require_auth = parse_bool_strict(
            &get_var,
            "SHARE_REQUIRE_AUTH",
            DEFAULT_SHARE_REQUIRE_AUTH,
            strict_env,
        )?;

        let directory_proxy_require_auth = parse_bool_strict(
            &get_var,
            "DIRECTORY_PROXY_REQUIRE_AUTH",
            DEFAULT_DIRECTORY_PROXY_REQUIRE_AUTH,
            strict_env,
        )?;

        let daily_hot_api_url = match get_var("DAILY_HOT_API_URL")
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
        {
            Some(url_str) => match url::Url::parse(&url_str) {
                Ok(parsed) => {
                    match crate::net_guard::validate_admin_configured_service_url(&parsed, true) {
                        Ok(()) => {
                            tracing::info!(
                                daily_hot_api_url = %url_str,
                                "Validated configured DAILY_HOT_API_URL upstream"
                            );
                            Some(url_str)
                        }
                        Err(err) => {
                            return Err(format!(
                                "安全启动校验失败：DAILY_HOT_API_URL 配置不安全（{url_str}）：{err}"
                            ));
                        }
                    }
                }
                Err(_) => {
                    return Err(format!(
                        "安全启动校验失败：DAILY_HOT_API_URL 不是有效的 URL（{url_str}）"
                    ));
                }
            },
            None => None,
        };

        let trusted_proxies =
            parse_trusted_proxies_strict(get_var("TRUSTED_PROXIES").as_deref(), strict_env)?;

        let max_upload_quota_mb = match get_var("MAX_UPLOAD_QUOTA_MB") {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<u64>() {
                Ok(mb) if mb > 0 => mb,
                _ if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：MAX_UPLOAD_QUOTA_MB 环境变量值无效（{raw:?}），必须为正整数"
                    ));
                }
                _ => {
                    tracing::warn!(value = %raw, "Invalid MAX_UPLOAD_QUOTA_MB env value, falling back to 100");
                    DEFAULT_MAX_UPLOAD_QUOTA_MB
                }
            },
            _ => DEFAULT_MAX_UPLOAD_QUOTA_MB,
        };

        let upload_rate_limit_per_min = match get_var("UPLOAD_RATE_LIMIT_PER_MIN") {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<usize>() {
                Ok(n) if n > 0 => n,
                _ if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：UPLOAD_RATE_LIMIT_PER_MIN 环境变量值无效（{raw:?}），必须为正整数"
                    ));
                }
                _ => DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN,
            },
            _ => DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN,
        };

        let directory_proxy_rate_limit_per_min = match get_var("DIRECTORY_PROXY_RATE_LIMIT_PER_MIN")
        {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<usize>() {
                Ok(n) if n > 0 => n,
                _ if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：DIRECTORY_PROXY_RATE_LIMIT_PER_MIN 环境变量值无效（{raw:?}），必须为正整数"
                    ));
                }
                _ => DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN,
            },
            _ => DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN,
        };

        let argon2_max_concurrency = match get_var("ARGON2_MAX_CONCURRENCY") {
            Some(raw) if !raw.trim().is_empty() => match raw.trim().parse::<usize>() {
                Ok(n) if (1..=64).contains(&n) => n,
                _ if strict_env => {
                    return Err(format!(
                        "安全启动校验失败：ARGON2_MAX_CONCURRENCY 环境变量值无效（{raw:?}），必须在 1..=64 范围内"
                    ));
                }
                _ => DEFAULT_ARGON2_MAX_CONCURRENCY,
            },
            _ => DEFAULT_ARGON2_MAX_CONCURRENCY,
        };

        let log_format = match get_var("LOG_FORMAT")
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
        {
            Some(ref fmt) if matches!(fmt.as_str(), "json" | "text") => fmt.clone(),
            Some(other) if strict_env => {
                return Err(format!(
                    "安全启动校验失败：LOG_FORMAT 环境变量值无效（{other:?}），仅支持 text 或 json"
                ));
            }
            Some(other) => {
                tracing::warn!(
                    value = %other,
                    "Invalid LOG_FORMAT value (expected 'text' or 'json'), falling back to 'text'"
                );
                "text".to_string()
            }
            None => "text".to_string(),
        };

        let metrics_token =
            read_secret_from_env_or_file(&get_var, &["METRICS_TOKEN"], "METRICS_TOKEN_FILE")?;

        let admin_users: Vec<String> = match get_var("ADMIN_USERS") {
            Some(raw) => {
                let mut list = Vec::new();
                for token in raw.split(',') {
                    let trimmed = token.trim();
                    if !trimmed.is_empty()
                        && !list
                            .iter()
                            .any(|existing: &String| existing.eq_ignore_ascii_case(trimmed))
                    {
                        list.push(trimmed.to_string());
                    }
                }
                list
            }
            None => Vec::new(),
        };

        let environment = {
            let trimmed = webdesk_env.trim().to_ascii_lowercase();
            if !trimmed.is_empty() {
                trimmed
            } else if dev_mode {
                "development".to_string()
            } else {
                "production".to_string()
            }
        };

        let cfg = Self {
            host,
            port,
            environment,
            dev_mode,
            database_url,
            upload_dir,
            frontend_dist_dir,
            presets_path,
            jwt_secret,
            jwt_secret_previous,
            jwt_expires_days,
            cookie_secure,
            cors_origins,
            allowed_extension_ids,
            registration_mode,
            allow_registration,
            max_users,
            share_require_auth,
            directory_proxy_require_auth,
            daily_hot_api_url,
            trust_proxy_headers,
            trusted_proxies,
            max_upload_quota_mb,
            upload_rate_limit_per_min,
            directory_proxy_rate_limit_per_min,
            argon2_max_concurrency,
            log_format,
            metrics_token,
            admin_users,
        };

        cfg.validate_security(is_prod_env)?;

        if using_default_jwt || cfg.jwt_secret.as_str() == DEFAULT_DEV_JWT_SECRET {
            tracing::warn!(
                "Using default development JWT_SECRET; set a strong >=32-byte JWT_SECRET before exposing this server."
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

    /// Enforce security guardrails:
    /// - Always reject `DEV_MODE=true` when `WEBDESK_ENV=production`.
    /// - Always reject wildcard `"*"` in `CORS_ORIGINS` and out-of-range `JWT_EXPIRES_DAYS` (`1..=365`).
    /// - Reject default or `< 32`-byte `JWT_SECRET` (and `< 32`-byte `METRICS_TOKEN` when configured)
    ///   whenever binding to a non-loopback `HOST`, running in `WEBDESK_ENV=production`, or enabling
    ///   `TRUST_PROXY_HEADERS=true`.
    pub fn validate_security(&self, is_production_env: bool) -> Result<(), String> {
        if is_production_env && self.dev_mode {
            return Err(
                "安全启动校验失败：生产环境（WEBDESK_ENV=production）严禁开启 DEV_MODE=true"
                    .to_string(),
            );
        }

        if self.cors_origins.iter().any(|origin| origin.trim() == "*") {
            return Err(
                "安全启动校验失败：CORS_ORIGINS 严禁包含通配符 \"*\"，请显式配置受信任的前端域名白名单"
                    .to_string(),
            );
        }

        if !(MIN_JWT_EXPIRES_DAYS..=MAX_JWT_EXPIRES_DAYS).contains(&self.jwt_expires_days) {
            return Err(format!(
                "安全启动校验失败：JWT_EXPIRES_DAYS 必须在 {MIN_JWT_EXPIRES_DAYS}..={MAX_JWT_EXPIRES_DAYS} 天范围内"
            ));
        }

        if self.jwt_secret.as_str() != DEFAULT_DEV_JWT_SECRET
            && is_weak_placeholder_secret(&self.jwt_secret)
        {
            return Err(
                "安全启动校验失败：JWT_SECRET 包含公开模板占位符或弱默认模式，请使用强随机密钥（如 openssl rand -hex 32）"
                    .to_string(),
            );
        }

        if let Some(ref prev_secret) = self.jwt_secret_previous {
            if prev_secret.trim().is_empty()
                || prev_secret.as_str() == DEFAULT_DEV_JWT_SECRET
                || is_weak_placeholder_secret(prev_secret)
            {
                return Err(
                    "安全启动校验失败：JWT_SECRET_PREVIOUS 严禁为空、使用默认开发密钥或公开占位符"
                        .to_string(),
                );
            }
        }

        if let Some(ref metrics_token) = self.metrics_token {
            if is_weak_placeholder_secret(metrics_token) {
                return Err(
                    "安全启动校验失败：METRICS_TOKEN 严禁使用公开模板占位符或弱默认模式，请使用强随机令牌"
                        .to_string(),
                );
            }
        }

        let non_loopback = !is_loopback_host(&self.host);
        let requires_strict_secrets = non_loopback || is_production_env || self.trust_proxy_headers;

        if (is_production_env || (!self.dev_mode && non_loopback)) && !self.cookie_secure {
            tracing::warn!(
                "安全配置警告：当前处于生产或非回环部署模式但 COOKIE_SECURE=false，鉴权 Cookie 未启用 Secure 属性；在 HTTPS 部署下请务必设置 COOKIE_SECURE=true！"
            );
        }

        if !requires_strict_secrets {
            return Ok(());
        }

        if self.jwt_secret.trim().is_empty()
            || self.jwt_secret.as_str() == DEFAULT_DEV_JWT_SECRET
            || self.jwt_secret.len() < 32
            || is_weak_placeholder_secret(&self.jwt_secret)
        {
            return Err(
                "安全启动校验失败：生产环境或非本机回环监听模式下，必须设置长度不少于 32 字节的非默认强随机 JWT_SECRET 环境变量"
                    .to_string(),
            );
        }

        if let Some(ref prev_secret) = self.jwt_secret_previous {
            if prev_secret.len() < 32 {
                return Err(
                    "安全启动校验失败：生产环境或严格模式下，已配置的 JWT_SECRET_PREVIOUS 长度不能少于 32 字节"
                        .to_string(),
                );
            }
        }

        for ext_id in &self.allowed_extension_ids {
            if !crate::is_valid_extension_id_token(ext_id) {
                return Err(format!(
                    "安全启动校验失败：生产环境或严格模式下，ALLOWED_EXTENSION_IDS 包含非法扩展 ID（{ext_id:?}）"
                ));
            }
        }

        if let Some(ref metrics_token) = self.metrics_token {
            if metrics_token.len() < MIN_METRICS_TOKEN_BYTES {
                return Err(format!(
                    "安全启动校验失败：生产环境或严格模式下，已配置的 METRICS_TOKEN 长度不能少于 {MIN_METRICS_TOKEN_BYTES} 字节"
                ));
            }
        }

        Ok(())
    }

    pub fn jwt_max_age_secs(&self) -> i64 {
        self.jwt_expires_days
            .clamp(MIN_JWT_EXPIRES_DAYS, MAX_JWT_EXPIRES_DAYS)
            .saturating_mul(86_400)
    }

    pub fn is_allowed_origin(&self, origin: &str) -> bool {
        crate::is_allowed_origin(
            origin,
            &self.cors_origins,
            &self.allowed_extension_ids,
            self.dev_mode,
        )
    }

    pub fn is_bootstrap_admin(&self, username: &str, email: Option<&str>) -> bool {
        self.admin_users.iter().any(|ident| {
            ident.eq_ignore_ascii_case(username)
                || email.is_some_and(|em| ident.eq_ignore_ascii_case(em))
        })
    }

    /// Resolve effective initial registration mode, preserving backward compatibility when
    /// callers/tests mutate `cfg.allow_registration = false` directly on `AppConfig::default()`.
    pub fn effective_registration_mode(&self) -> RegistrationMode {
        if !self.allow_registration {
            RegistrationMode::Closed
        } else {
            self.registration_mode
        }
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 3000,
            environment: "development".to_string(),
            dev_mode: false,
            database_url: "sqlite:data/webdesk.db?mode=rwc".to_string(),
            upload_dir: "data/uploads".to_string(),
            frontend_dist_dir: resolve_default_path("../frontend/dist", "frontend/dist"),
            presets_path: resolve_default_path("../docs/presets.json", "docs/presets.json"),
            jwt_secret: Zeroizing::new(DEFAULT_DEV_JWT_SECRET.to_string()),
            jwt_secret_previous: None,
            jwt_expires_days: DEFAULT_JWT_EXPIRES_DAYS,
            cookie_secure: false,
            cors_origins: vec![
                "http://localhost:5173".to_string(),
                "http://127.0.0.1:5173".to_string(),
            ],
            allowed_extension_ids: vec![DEFAULT_EXTENSION_ID.to_string()],
            registration_mode: DEFAULT_REGISTRATION_MODE,
            allow_registration: DEFAULT_ALLOW_REGISTRATION,
            max_users: None,
            share_require_auth: DEFAULT_SHARE_REQUIRE_AUTH,
            directory_proxy_require_auth: DEFAULT_DIRECTORY_PROXY_REQUIRE_AUTH,
            daily_hot_api_url: None,
            trust_proxy_headers: false,
            trusted_proxies: default_trusted_proxies(),
            max_upload_quota_mb: DEFAULT_MAX_UPLOAD_QUOTA_MB,
            upload_rate_limit_per_min: DEFAULT_UPLOAD_RATE_LIMIT_PER_MIN,
            directory_proxy_rate_limit_per_min: DEFAULT_DIRECTORY_PROXY_RATE_LIMIT_PER_MIN,
            argon2_max_concurrency: DEFAULT_ARGON2_MAX_CONCURRENCY,
            log_format: "text".to_string(),
            metrics_token: None,
            admin_users: Vec::new(),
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
        assert!(!cfg.share_require_auth);
        assert!(!cfg.trust_proxy_headers);
        assert_eq!(cfg.trusted_proxies, default_trusted_proxies());
        assert_eq!(cfg.max_upload_quota_mb, 100);
        assert_eq!(cfg.jwt_expires_days, DEFAULT_JWT_EXPIRES_DAYS);
        assert_eq!(cfg.jwt_expires_days, 30);
        assert_eq!(cfg.allowed_extension_ids, vec![DEFAULT_EXTENSION_ID]);
        // Loopback + non-production env passes validation for local dev ergonomics
        assert!(cfg.validate_security(false).is_ok());
    }

    #[test]
    fn test_production_or_non_loopback_rejects_default_or_short_secrets_and_wildcard_cors() {
        let mut cfg = AppConfig::default();
        // Wildcard CORS `*` is ALWAYS rejected (even on loopback dev)
        cfg.cors_origins.push("*".to_string());
        assert!(cfg.validate_security(false).is_err());
        cfg.dev_mode = true;
        assert!(cfg.validate_security(false).is_err());
        cfg.dev_mode = false;
        cfg.cors_origins = vec!["http://localhost:5173".to_string()];

        // Production env on 127.0.0.1 with default secrets -> fail
        assert!(cfg.validate_security(true).is_err());

        // Non-loopback host 0.0.0.0 with default secrets -> fail EVEN when dev_mode = true
        cfg.host = "0.0.0.0".to_string();
        assert!(cfg.validate_security(false).is_err());
        cfg.dev_mode = true;
        assert!(cfg.validate_security(false).is_err());
        cfg.dev_mode = false;

        // Short JWT secret (< 32 bytes) -> fail
        cfg.jwt_secret = Zeroizing::new("too-short-jwt-secret".to_string());
        assert!(cfg.validate_security(false).is_err());

        // Valid >= 32-byte JWT secret + out-of-bounds jwt_expires_days -> fail
        cfg.jwt_secret = Zeroizing::new("0123456789abcdef0123456789abcdef-strong".to_string());
        cfg.jwt_expires_days = 366;
        assert!(cfg.validate_security(false).is_err());
        cfg.jwt_expires_days = 0;
        assert!(cfg.validate_security(false).is_err());
        cfg.jwt_expires_days = DEFAULT_JWT_EXPIRES_DAYS;

        // Short METRICS_TOKEN (< 32 bytes) in strict mode -> fail
        cfg.metrics_token = Some(Zeroizing::new("short-metrics-token".to_string()));
        assert!(cfg.validate_security(false).is_err());
        assert!(cfg.validate_security(true).is_err());

        // Strong METRICS_TOKEN (>= 32 bytes) -> pass
        cfg.metrics_token = Some(Zeroizing::new(
            "metrics-token-strong-secret-at-least-32-bytes".to_string(),
        ));
        assert!(cfg.validate_security(false).is_ok());
        assert!(cfg.validate_security(true).is_ok());

        let clamped_days_cfg = AppConfig::try_from_lookup(|k| match k {
            "WEBDESK_ENV" => Some("production".to_string()),
            "JWT_SECRET" => Some("distinct-jwt-secret-key-at-least-32-bytes!!".to_string()),
            "JWT_EXPIRES_DAYS" => Some("999999999999".to_string()),
            _ => None,
        })
        .expect("strong secret should pass in production");
        assert_eq!(clamped_days_cfg.jwt_expires_days, MAX_JWT_EXPIRES_DAYS);
        assert_eq!(clamped_days_cfg.jwt_max_age_secs(), 365 * 86_400);
    }

    #[test]
    fn test_trust_proxy_headers_enforces_strict_env_fail_fast_even_on_loopback() {
        // Loopback + TRUST_PROXY_HEADERS=true MUST enforce strict_env parsing & secret rules
        let invalid_port = AppConfig::try_from_lookup(|k| match k {
            "HOST" => Some("127.0.0.1".to_string()),
            "TRUST_PROXY_HEADERS" => Some("true".to_string()),
            "JWT_SECRET" => Some("strong-jwt-secret-for-proxy-mode-32bytes!".to_string()),
            "PORT" => Some("not-a-port".to_string()),
            _ => None,
        });
        assert!(
            invalid_port.is_err(),
            "TRUST_PROXY_HEADERS=true must fail fast on invalid PORT even on 127.0.0.1"
        );

        let invalid_max_users = AppConfig::try_from_lookup(|k| match k {
            "HOST" => Some("127.0.0.1".to_string()),
            "TRUST_PROXY_HEADERS" => Some("true".to_string()),
            "JWT_SECRET" => Some("strong-jwt-secret-for-proxy-mode-32bytes!".to_string()),
            "MAX_USERS" => Some("oops".to_string()),
            _ => None,
        });
        assert!(
            invalid_max_users.is_err(),
            "TRUST_PROXY_HEADERS=true must fail fast on invalid MAX_USERS even on 127.0.0.1"
        );

        let short_metrics = AppConfig::try_from_lookup(|k| match k {
            "HOST" => Some("127.0.0.1".to_string()),
            "TRUST_PROXY_HEADERS" => Some("true".to_string()),
            "JWT_SECRET" => Some("strong-jwt-secret-for-proxy-mode-32bytes!".to_string()),
            "METRICS_TOKEN" => Some("too-short".to_string()),
            _ => None,
        });
        assert!(
            short_metrics.is_err(),
            "TRUST_PROXY_HEADERS=true must reject METRICS_TOKEN < 32 bytes"
        );

        let valid_proxy = AppConfig::try_from_lookup(|k| match k {
            "HOST" => Some("127.0.0.1".to_string()),
            "TRUST_PROXY_HEADERS" => Some("true".to_string()),
            "JWT_SECRET" => Some("strong-jwt-secret-for-proxy-mode-32bytes!".to_string()),
            "SHARE_REQUIRE_AUTH" => Some("true".to_string()),
            "METRICS_TOKEN" => Some("metrics-token-strong-secret-at-least-32-bytes".to_string()),
            _ => None,
        })
        .expect("valid loopback + TRUST_PROXY_HEADERS config should pass");
        assert!(valid_proxy.trust_proxy_headers);
        assert!(valid_proxy.share_require_auth);
    }

    #[test]
    fn test_parse_trusted_proxies_cidr_and_resolve_default_path() {
        let env_example = parse_trusted_proxies(Some("127.0.0.1/32,::1/128"));
        assert_eq!(env_example, default_trusted_proxies());

        let parsed = parse_trusted_proxies(Some(
            " 10.0.0.1 , ::1/128 , invalid_ip , 172.16.0.0/12 , 127.0.0.1/32 , 10.0.0.1/32 ",
        ));
        assert_eq!(
            parsed,
            vec![
                "10.0.0.1/32".parse::<IpNet>().unwrap(),
                "::1/128".parse::<IpNet>().unwrap(),
                "172.16.0.0/12".parse::<IpNet>().unwrap(),
                "127.0.0.1/32".parse::<IpNet>().unwrap(),
            ]
        );
        assert!(parsed[2].contains("172.18.0.5".parse().unwrap()));
        assert!(parsed[2].contains("::ffff:172.31.255.254".parse().unwrap()));
        assert!(!parsed[2].contains("172.32.0.1".parse().unwrap()));

        assert_eq!(parse_trusted_proxies(None), default_trusted_proxies());
        assert_eq!(parse_trusted_proxies(Some("  ")), default_trusted_proxies());

        // Nonexistent primary with existing fallback switches to fallback
        let fallback_hit = resolve_default_path("__nonexistent_primary_path__", "Cargo.toml");
        assert_eq!(fallback_hit, "Cargo.toml");

        // Both nonexistent keeps primary
        let keep_primary =
            resolve_default_path("__nonexistent_primary__", "__nonexistent_fallback__");
        assert_eq!(keep_primary, "__nonexistent_primary__");
    }

    #[test]
    fn test_registration_mode_env_precedence_and_legacy_fallback() {
        // Default: Open
        let default_cfg = AppConfig::try_from_lookup(|_| None).unwrap();
        assert_eq!(default_cfg.registration_mode, RegistrationMode::Open);
        assert!(default_cfg.allow_registration);

        // Legacy ALLOW_REGISTRATION=false -> Closed
        let legacy_closed = AppConfig::try_from_lookup(|k| match k {
            "ALLOW_REGISTRATION" => Some("false".to_string()),
            _ => None,
        })
        .unwrap();
        assert_eq!(legacy_closed.registration_mode, RegistrationMode::Closed);
        assert!(!legacy_closed.allow_registration);

        // REGISTRATION_MODE takes precedence over legacy ALLOW_REGISTRATION
        let invite_override = AppConfig::try_from_lookup(|k| match k {
            "REGISTRATION_MODE" => Some("invite_only".to_string()),
            "ALLOW_REGISTRATION" => Some("false".to_string()),
            _ => None,
        })
        .unwrap();
        assert_eq!(
            invite_override.registration_mode,
            RegistrationMode::InviteOnly
        );
        assert!(invite_override.allow_registration);

        let closed_override = AppConfig::try_from_lookup(|k| match k {
            "REGISTRATION_MODE" => Some("closed".to_string()),
            "ALLOW_REGISTRATION" => Some("true".to_string()),
            _ => None,
        })
        .unwrap();
        assert_eq!(closed_override.registration_mode, RegistrationMode::Closed);
        assert!(!closed_override.allow_registration);

        // Strict env rejects invalid REGISTRATION_MODE
        let invalid_strict = AppConfig::try_from_lookup(|k| match k {
            "WEBDESK_ENV" => Some("production".to_string()),
            "JWT_SECRET" => Some("strong-jwt-secret-key-at-least-32-bytes!!".to_string()),
            "REGISTRATION_MODE" => Some("bogus".to_string()),
            _ => None,
        });
        assert!(invalid_strict.is_err());

        // Non-strict env falls back to ALLOW_REGISTRATION when REGISTRATION_MODE is invalid
        let invalid_dev = AppConfig::try_from_lookup(|k| match k {
            "REGISTRATION_MODE" => Some("bogus".to_string()),
            "ALLOW_REGISTRATION" => Some("false".to_string()),
            _ => None,
        })
        .unwrap();
        assert_eq!(invalid_dev.registration_mode, RegistrationMode::Closed);
        assert!(!invalid_dev.allow_registration);
    }
}
