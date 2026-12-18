use std::{sync::Arc, time::Duration};

use axum::{
    extract::{FromRef, FromRequestParts},
    http::{header, header::HeaderName, request::Parts, HeaderMap, HeaderValue, Method},
};
use axum_extra::extract::CookieJar;

use crate::{
    config::AppConfig,
    crypto, db,
    error::AppError,
    middleware::request_id::REQUEST_ID_HEADER,
    models::{AppState, AuthCacheLookup, SessionCacheLookup, SESSION_LAST_SEEN_THROTTLE},
};

pub const AUTH_COOKIE_NAME: &str = "webdesk_token";
pub const SESSION_EXPIRES_AT_HEADER: HeaderName = HeaderName::from_static("x-session-expires-at");
pub const SESSION_REFRESH_RECOMMENDED_HEADER: HeaderName =
    HeaderName::from_static("x-session-refresh");
const ADMIN_READ_RATE_LIMIT_PER_MIN: usize = 180;
const ADMIN_WRITE_RATE_LIMIT_PER_MIN: usize = 60;

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: String,
    pub username: String,
    pub role: String,
    pub token_version: i64,
    pub session_id: Option<String>,
    pub token_iat: u64,
    pub token_exp: u64,
    pub used_previous_secret: bool,
}

/// Strict administrator extractor for `/api/v1/admin/*`:
/// 1. Explicitly rejects browser extension origins (`chrome-extension://`, `moz-extension://`).
/// 2. Authenticates via `AuthUser` (Bearer/Cookie + fail-closed Cookie CSRF + active session check).
/// 3. Re-verifies live `role == 'admin'` and `disabled_at IS NULL` directly against `read_db`
///    (eliminating stale privilege windows after demotion or disable).
/// 4. Applies dedicated per-admin sliding-window rate limiting (`admin_rate_limiter`).
#[derive(Debug, Clone)]
pub struct AdminUser {
    pub user_id: String,
    pub username: String,
    pub token_version: i64,
    pub session_id: Option<String>,
    pub token_iat: u64,
    pub token_exp: u64,
    pub used_previous_secret: bool,
    pub request_id: String,
}

#[derive(Debug, Clone)]
pub struct OptionalAuthUser(pub Option<AuthUser>);

/// Auth extractor for `POST /api/v1/auth/logout`:
/// tries `Authorization: Bearer <token>` first; if Bearer is absent or invalid/expired/revoked,
/// falls back to the `webdesk_token` Cookie (enforcing CSRF origin check) so a stale Bearer header
/// never leaves an active Cookie session unrevoked on logout.
#[derive(Debug, Clone)]
pub struct LogoutAuthUser(pub Option<AuthUser>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TokenSource {
    Bearer,
    Cookie,
}

fn extract_bearer_token(headers: &axum::http::HeaderMap) -> Option<String> {
    let auth_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())?;
    let trimmed = auth_header.trim();
    if trimmed.len() > 7
        && trimmed
            .as_bytes()
            .get(..7)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"bearer "))
    {
        let token = trimmed[7..].trim();
        if !token.is_empty() {
            return Some(token.to_string());
        }
    }
    None
}

fn extract_cookie_token(headers: &axum::http::HeaderMap) -> Option<String> {
    let jar = CookieJar::from_headers(headers);
    let cookie = jar.get(AUTH_COOKIE_NAME)?;
    let token = cookie.value().trim();
    (!token.is_empty()).then(|| token.to_string())
}

/// Extract JWT token from `Authorization: Bearer <token>` first,
/// falling back to the `webdesk_token` HttpOnly cookie.
fn extract_token_from_parts(parts: &Parts) -> Option<(String, TokenSource)> {
    if let Some(token) = extract_bearer_token(&parts.headers) {
        return Some((token, TokenSource::Bearer));
    }
    if let Some(token) = extract_cookie_token(&parts.headers) {
        return Some((token, TokenSource::Cookie));
    }
    None
}

fn extract_origin_from_referer(referer: &str) -> Option<String> {
    let parsed = url::Url::parse(referer.trim()).ok()?;
    match parsed.scheme() {
        "http" | "https" => {
            let host = parsed.host_str()?;
            match parsed.port() {
                Some(port) => Some(format!("{}://{}:{}", parsed.scheme(), host, port)),
                None => Some(format!("{}://{}", parsed.scheme(), host)),
            }
        }
        "chrome-extension" | "moz-extension" => {
            let host = parsed.host_str()?;
            Some(format!("{}://{}", parsed.scheme(), host))
        }
        _ => None,
    }
}

fn is_strict_same_origin(
    origin_str: &str,
    parts: &Parts,
    sec_fetch_site: Option<&str>,
    cookie_secure: bool,
) -> bool {
    if let Some(sfs) = sec_fetch_site {
        if !sfs.eq_ignore_ascii_case("same-origin") {
            return false;
        }
    }

    let Ok(parsed_origin) = url::Url::parse(origin_str.trim()) else {
        return false;
    };
    if !matches!(parsed_origin.scheme(), "http" | "https") {
        return false;
    }
    if cookie_secure && parsed_origin.scheme() != "https" {
        return false;
    }
    let Some(origin_host) = parsed_origin.host_str() else {
        return false;
    };
    let Some(origin_port) = parsed_origin.port_or_known_default() else {
        return false;
    };

    let Some(host_header) = parts
        .headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|h| !h.is_empty())
    else {
        return false;
    };

    if host_header.contains('/')
        || host_header.contains('?')
        || host_header.contains('#')
        || host_header.contains('@')
        || host_header.chars().any(|c| c.is_whitespace())
    {
        return false;
    }

    let Ok(parsed_host) = url::Url::parse(&format!("{}://{}", parsed_origin.scheme(), host_header))
    else {
        return false;
    };
    if !parsed_host.username().is_empty()
        || parsed_host.password().is_some()
        || parsed_host.query().is_some()
        || parsed_host.fragment().is_some()
        || (parsed_host.path() != "/" && !parsed_host.path().is_empty())
    {
        return false;
    }

    let Some(req_host) = parsed_host.host_str() else {
        return false;
    };
    let Some(req_port) = parsed_host.port_or_known_default() else {
        return false;
    };

    origin_host.eq_ignore_ascii_case(req_host) && origin_port == req_port
}

/// Fail-closed CSRF origin verification when a non-safe write request authenticates via Cookie fallback
/// (without `Authorization: Bearer`):
/// 1. Rejects immediately if `Sec-Fetch-Site: cross-site` is present.
/// 2. Validates `Origin` header against `config.is_allowed_origin` OR strict same-origin (`Origin` host+port
///    matches request `Host` header, and if `Sec-Fetch-Site` is present it must be `same-origin`).
/// 3. Falls back to parsing origin from `Referer` header when `Origin` is absent (same allowlist or strict same-origin).
/// 4. Returns `403 Forbidden` if both `Origin` and `Referer` are missing.
fn validate_cookie_csrf_origin(parts: &Parts, config: &AppConfig) -> Result<(), AppError> {
    let is_unsafe_write = matches!(
        parts.method,
        Method::POST | Method::PUT | Method::DELETE | Method::PATCH
    );
    if !is_unsafe_write {
        return Ok(());
    }

    let sec_fetch_site = parts
        .headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(sfs) = sec_fetch_site {
        if sfs.eq_ignore_ascii_case("cross-site") {
            return Err(AppError::Forbidden(
                "跨站请求来源未受信任（CSRF 拦截）".to_string(),
            ));
        }
    }

    if let Some(origin_val) = parts.headers.get(header::ORIGIN) {
        let origin_str = origin_val.to_str().map(str::trim).unwrap_or("");
        if origin_str.is_empty()
            || origin_str.eq_ignore_ascii_case("null")
            || (!config.is_allowed_origin(origin_str)
                && !is_strict_same_origin(origin_str, parts, sec_fetch_site, config.cookie_secure))
        {
            return Err(AppError::Forbidden(
                "跨站请求来源未受信任（CSRF 拦截）".to_string(),
            ));
        }
        return Ok(());
    }

    if let Some(referer_val) = parts.headers.get(header::REFERER) {
        let referer_str = referer_val.to_str().map(str::trim).unwrap_or("");
        if let Some(referer_origin) = extract_origin_from_referer(referer_str) {
            if config.is_allowed_origin(&referer_origin)
                || is_strict_same_origin(
                    &referer_origin,
                    parts,
                    sec_fetch_site,
                    config.cookie_secure,
                )
            {
                return Ok(());
            }
        }
        return Err(AppError::Forbidden(
            "跨站请求来源未受信任（CSRF 拦截）".to_string(),
        ));
    }

    Err(AppError::Forbidden(
        "缺少受信任的请求来源头（Origin/Referer），拒绝 Cookie 写请求（CSRF 拦截）".to_string(),
    ))
}

async fn verify_session_if_present(
    user_id: &str,
    session_id: Option<&str>,
    app_state: &AppState,
) -> Result<(), AppError> {
    let Some(sid) = session_id else {
        // Legacy JWT without `sid` claim remains valid as long as `token_version` matches.
        return Ok(());
    };

    let now = chrono::Utc::now();
    match app_state.lookup_cached_session(sid).await {
        SessionCacheLookup::Active {
            user_id: cached_uid,
            expires_at,
            needs_last_seen_touch,
        } => {
            if cached_uid != user_id {
                return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
            }
            if expires_at <= now {
                return Err(AppError::Unauthorized("登录已过期，请重新登录".to_string()));
            }
            if needs_last_seen_touch {
                app_state.queue_session_last_seen_touch(sid, db::format_utc_rfc3339(now));
            }
            return Ok(());
        }
        SessionCacheLookup::Revoked => {
            return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
        }
        SessionCacheLookup::Miss => {
            if app_state.is_cached_missing_session(sid).await {
                return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
            }
        }
    }

    let row: Option<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT user_id, last_seen_at, expires_at, revoked_at FROM user_sessions WHERE id = ?1 LIMIT 1",
    )
    .bind(sid)
    .fetch_optional(&app_state.read_db)
    .await
    .map_err(AppError::Database)?;

    let Some((db_user_id, last_seen_str, expires_str, revoked_at)) = row else {
        app_state.set_cached_missing_session(sid.to_string()).await;
        return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
    };

    if db_user_id != user_id || revoked_at.is_some() {
        app_state.invalidate_session_cache(sid).await;
        return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
    }

    let expires_at = chrono::DateTime::parse_from_rfc3339(&expires_str)
        .map(|dt| dt.with_timezone(&chrono::Utc))
        .map_err(|_| AppError::session_revoked("登录状态已失效，请重新登录"))?;

    if expires_at <= now {
        let cached_ok = app_state
            .set_cached_session(sid.to_string(), db_user_id, expires_at, true)
            .await;
        if !cached_ok {
            return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
        }
        return Err(AppError::Unauthorized("登录已过期，请重新登录".to_string()));
    }

    let throttle_secs = SESSION_LAST_SEEN_THROTTLE.as_secs() as i64;
    let should_touch = chrono::DateTime::parse_from_rfc3339(&last_seen_str)
        .map(|dt| (now - dt.with_timezone(&chrono::Utc)).num_seconds() >= throttle_secs)
        .unwrap_or(true);

    let cached_ok = app_state
        .set_cached_session(sid.to_string(), db_user_id, expires_at, true)
        .await;
    if !cached_ok {
        return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
    }

    if should_touch {
        app_state.queue_session_last_seen_touch(sid, db::format_utc_rfc3339(now));
    }

    Ok(())
}

async fn verify_token_and_version(token: &str, app_state: &AppState) -> Result<AuthUser, AppError> {
    let (claims, used_previous_secret) = crypto::verify_jwt_with_fallback_meta(
        token,
        app_state.config.jwt_secret.as_str(),
        app_state
            .config
            .jwt_secret_previous
            .as_deref()
            .map(String::as_str),
    )?;

    match app_state.lookup_cached_auth_user(&claims.sub).await {
        AuthCacheLookup::Hit {
            username,
            role,
            disabled,
            token_version: cached_token_version,
        } => {
            if disabled {
                return Err(AppError::account_disabled("账号已被禁用，请联系管理员"));
            }
            if claims.ver != cached_token_version {
                return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
            }
            verify_session_if_present(&claims.sub, claims.sid.as_deref(), app_state).await?;
            return Ok(AuthUser {
                user_id: claims.sub,
                username,
                role,
                token_version: claims.ver,
                session_id: claims.sid,
                token_iat: claims.iat,
                token_exp: claims.exp,
                used_previous_secret,
            });
        }
        AuthCacheLookup::Disabled(_) => {
            return Err(AppError::account_disabled("账号已被禁用，请联系管理员"));
        }
        AuthCacheLookup::VersionFloor(min_token_version) => {
            if claims.ver < min_token_version {
                return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
            }
        }
        AuthCacheLookup::Miss => {}
    }

    let row: Option<(String, String, Option<String>, i64)> = sqlx::query_as(
        "SELECT username, role, disabled_at, token_version FROM users WHERE id = ?1 LIMIT 1",
    )
    .bind(&claims.sub)
    .fetch_optional(&app_state.read_db)
    .await
    .map_err(AppError::Database)?;

    let (username, role, disabled_at, db_token_version) =
        row.ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;
    let is_disabled = disabled_at.is_some();

    let (effective_token_version, effective_disabled) = app_state
        .set_cached_auth_user_full(
            claims.sub.clone(),
            username.clone(),
            role.clone(),
            is_disabled,
            db_token_version,
        )
        .await;

    if effective_disabled {
        return Err(AppError::account_disabled("账号已被禁用，请联系管理员"));
    }

    if claims.ver != effective_token_version {
        return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
    }

    verify_session_if_present(&claims.sub, claims.sid.as_deref(), app_state).await?;

    Ok(AuthUser {
        user_id: claims.sub,
        username,
        role,
        token_version: claims.ver,
        session_id: claims.sid,
        token_iat: claims.iat,
        token_exp: claims.exp,
        used_previous_secret,
    })
}

impl<S> FromRequestParts<S> for AuthUser
where
    S: Send + Sync,
    Arc<AppState>: FromRef<S>,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = Arc::<AppState>::from_ref(state);
        let (token, source) = extract_token_from_parts(parts)
            .ok_or_else(|| AppError::Unauthorized("未登录或登录已过期".to_string()))?;

        if source == TokenSource::Cookie {
            validate_cookie_csrf_origin(parts, &app_state.config)?;
        }

        verify_token_and_version(&token, &app_state).await
    }
}

fn is_browser_extension_origin(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("chrome-extension://") || lower.starts_with("moz-extension://")
}

impl<S> FromRequestParts<S> for AdminUser
where
    S: Send + Sync,
    Arc<AppState>: FromRef<S>,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        if let Some(origin) = parts
            .headers
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
        {
            if is_browser_extension_origin(origin) {
                return Err(AppError::Forbidden(
                    "管理接口禁止来自浏览器扩展的请求".to_string(),
                ));
            }
        }
        if let Some(referer) = parts
            .headers
            .get(header::REFERER)
            .and_then(|v| v.to_str().ok())
        {
            if is_browser_extension_origin(referer) {
                return Err(AppError::Forbidden(
                    "管理接口禁止来自浏览器扩展的请求".to_string(),
                ));
            }
        }

        let auth = AuthUser::from_request_parts(parts, state).await?;
        let app_state = Arc::<AppState>::from_ref(state);

        // Always verify live admin role & active status from SQLite read pool
        let live: Option<(String, Option<String>)> =
            sqlx::query_as("SELECT role, disabled_at FROM users WHERE id = ?1 LIMIT 1")
                .bind(&auth.user_id)
                .fetch_optional(&app_state.read_db)
                .await
                .map_err(AppError::Database)?;

        let Some((live_role, live_disabled_at)) = live else {
            return Err(AppError::Unauthorized("用户不存在或登录已过期".to_string()));
        };

        if live_disabled_at.is_some() {
            return Err(AppError::account_disabled("账号已被禁用，请联系管理员"));
        }

        if live_role != "admin" {
            return Err(AppError::admin_required("需要管理员权限才能执行此操作"));
        }

        let is_write = matches!(
            parts.method,
            Method::POST | Method::PUT | Method::DELETE | Method::PATCH
        );
        let (rl_key, rl_limit) = if is_write {
            (
                format!("admin_write:user:{}", auth.user_id),
                ADMIN_WRITE_RATE_LIMIT_PER_MIN,
            )
        } else {
            (
                format!("admin_read:user:{}", auth.user_id),
                ADMIN_READ_RATE_LIMIT_PER_MIN,
            )
        };
        if !app_state.admin_rate_limiter.check_and_record(
            &rl_key,
            Duration::from_secs(60),
            rl_limit,
        ) {
            tracing::warn!(
                event = "admin.rate_limited",
                user_id = %auth.user_id,
                username = %auth.username,
                is_write,
                "Admin API rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "管理操作过于频繁，请稍后再试".to_string(),
            ));
        }

        let request_id = parts
            .headers
            .get(&REQUEST_ID_HEADER)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();

        Ok(AdminUser {
            user_id: auth.user_id,
            username: auth.username,
            token_version: auth.token_version,
            session_id: auth.session_id,
            token_iat: auth.token_iat,
            token_exp: auth.token_exp,
            used_previous_secret: auth.used_previous_secret,
            request_id,
        })
    }
}

impl<S> FromRequestParts<S> for OptionalAuthUser
where
    S: Send + Sync,
    Arc<AppState>: FromRef<S>,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = Arc::<AppState>::from_ref(state);
        let Some((token, source)) = extract_token_from_parts(parts) else {
            return Ok(OptionalAuthUser(None));
        };

        if source == TokenSource::Cookie {
            validate_cookie_csrf_origin(parts, &app_state.config)?;
        }

        let user = match verify_token_and_version(&token, &app_state).await {
            Ok(u) => Some(u),
            Err(AppError::Database(db_err)) => {
                tracing::error!(
                    error = %db_err,
                    "Database error while verifying token in OptionalAuthUser"
                );
                None
            }
            Err(_) => None,
        };
        Ok(OptionalAuthUser(user))
    }
}

impl<S> FromRequestParts<S> for LogoutAuthUser
where
    S: Send + Sync,
    Arc<AppState>: FromRef<S>,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = Arc::<AppState>::from_ref(state);

        if let Some(bearer_token) = extract_bearer_token(&parts.headers) {
            match verify_token_and_version(&bearer_token, &app_state).await {
                Ok(user) => return Ok(LogoutAuthUser(Some(user))),
                Err(AppError::Database(db_err)) => {
                    tracing::error!(
                        error = %db_err,
                        "Database error while verifying Bearer token in LogoutAuthUser"
                    );
                }
                Err(_) => {}
            }
        }

        let Some(cookie_token) = extract_cookie_token(&parts.headers) else {
            return Ok(LogoutAuthUser(None));
        };

        validate_cookie_csrf_origin(parts, &app_state.config)?;

        let user = match verify_token_and_version(&cookie_token, &app_state).await {
            Ok(u) => Some(u),
            Err(AppError::Database(db_err)) => {
                tracing::error!(
                    error = %db_err,
                    "Database error while verifying Cookie token in LogoutAuthUser"
                );
                None
            }
            Err(_) => None,
        };
        Ok(LogoutAuthUser(user))
    }
}

/// Attach non-sensitive sliding session lifecycle hint headers (`X-Session-Expires-At` and
/// optional `X-Session-Refresh: 1`) so Cookie-based Web clients and Extension clients can
/// trigger `POST /api/v1/auth/refresh` seamlessly without guessing cookie expiration.
pub fn append_session_hint_headers(
    headers: &mut HeaderMap,
    token_iat: u64,
    token_exp: u64,
    has_session_id: bool,
    used_previous_secret: bool,
    config: &AppConfig,
) {
    if token_exp > 0 {
        if let Ok(val) = HeaderValue::from_str(&token_exp.to_string()) {
            headers.insert(SESSION_EXPIRES_AT_HEADER, val);
        }
    }
    let now_secs = chrono::Utc::now().timestamp().max(0) as u64;
    if crypto::should_refresh_jwt_claims(
        token_iat,
        token_exp,
        now_secs,
        config.jwt_max_age_secs(),
        has_session_id,
        used_previous_secret,
    ) {
        headers.insert(
            SESSION_REFRESH_RECOMMENDED_HEADER,
            HeaderValue::from_static("1"),
        );
    }
}

/// Build the `Set-Cookie` header value for storing `webdesk_token`.
pub fn build_auth_cookie_header(token: &str, config: &AppConfig) -> HeaderValue {
    let secure = if config.cookie_secure { "; Secure" } else { "" };
    let value = format!(
        "{name}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}{secure}",
        name = AUTH_COOKIE_NAME,
        max_age = config.jwt_max_age_secs(),
    );
    HeaderValue::from_str(&value).expect("valid Set-Cookie header value")
}

/// Build the `Set-Cookie` header value that clears `webdesk_token`.
pub fn build_logout_cookie_header(config: &AppConfig) -> HeaderValue {
    let secure = if config.cookie_secure { "; Secure" } else { "" };
    let value = format!(
        "{name}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{secure}",
        name = AUTH_COOKIE_NAME,
    );
    HeaderValue::from_str(&value).expect("valid logout Set-Cookie header value")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;

    #[test]
    fn test_cookie_csrf_fail_closed_with_origin_referer_and_sec_fetch_site() {
        let cfg = AppConfig::default(); // allows http://localhost:5173

        // 1. Missing both Origin and Referer on POST -> 403 Forbidden (Fail-Closed)
        let (parts_missing, _) = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/user/profile")
            .body(())
            .unwrap()
            .into_parts();
        assert!(matches!(
            validate_cookie_csrf_origin(&parts_missing, &cfg),
            Err(AppError::Forbidden(_))
        ));

        // 2. Allowed Referer fallback when Origin is absent -> Ok
        let (parts_ref_ok, _) = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/user/profile")
            .header(header::REFERER, "http://localhost:5173/desktop?tab=profile")
            .body(())
            .unwrap()
            .into_parts();
        assert!(validate_cookie_csrf_origin(&parts_ref_ok, &cfg).is_ok());

        // 3. Allowed Referer BUT Sec-Fetch-Site: cross-site -> 403 Forbidden
        let (parts_sfs_cross, _) = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/user/profile")
            .header(header::REFERER, "http://localhost:5173/desktop")
            .header("sec-fetch-site", "cross-site")
            .body(())
            .unwrap()
            .into_parts();
        assert!(matches!(
            validate_cookie_csrf_origin(&parts_sfs_cross, &cfg),
            Err(AppError::Forbidden(_))
        ));

        // 4. Origin: null with spoofed/leftover Referer -> 403 Forbidden
        let (parts_null_origin, _) = Request::builder()
            .method(Method::POST)
            .uri("/api/v1/user/profile")
            .header(header::ORIGIN, "null")
            .header(header::REFERER, "http://localhost:5173/desktop")
            .body(())
            .unwrap()
            .into_parts();
        assert!(matches!(
            validate_cookie_csrf_origin(&parts_null_origin, &cfg),
            Err(AppError::Forbidden(_))
        ));

        // 5. Safe GET without Origin or Referer -> Ok
        let (parts_get, _) = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/user/me")
            .body(())
            .unwrap()
            .into_parts();
        assert!(validate_cookie_csrf_origin(&parts_get, &cfg).is_ok());
    }
}
