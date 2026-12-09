use std::sync::Arc;

use axum::{
    extract::{FromRef, FromRequestParts},
    http::{header, request::Parts, HeaderValue, Method},
};
use axum_extra::extract::CookieJar;

use crate::{
    config::AppConfig,
    crypto,
    error::AppError,
    models::{AppState, AuthCacheLookup},
};

pub const AUTH_COOKIE_NAME: &str = "webdesk_token";

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: String,
    pub username: String,
    pub token_version: i64,
}

#[derive(Debug, Clone)]
pub struct OptionalAuthUser(pub Option<AuthUser>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TokenSource {
    Bearer,
    Cookie,
}

/// Extract JWT token from `Authorization: Bearer <token>` first,
/// falling back to the `webdesk_token` HttpOnly cookie.
fn extract_token_from_parts(parts: &Parts) -> Option<(String, TokenSource)> {
    if let Some(auth_header) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth_header.trim();
        if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            let token = trimmed[7..].trim();
            if !token.is_empty() {
                return Some((token.to_string(), TokenSource::Bearer));
            }
        }
    }

    let jar = CookieJar::from_headers(&parts.headers);
    if let Some(cookie) = jar.get(AUTH_COOKIE_NAME) {
        let token = cookie.value().trim();
        if !token.is_empty() {
            return Some((token.to_string(), TokenSource::Cookie));
        }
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

async fn verify_token_and_version(token: &str, app_state: &AppState) -> Result<AuthUser, AppError> {
    let claims = crypto::verify_jwt_with_fallback(
        token,
        &app_state.config.jwt_secret,
        app_state.config.jwt_secret_previous.as_deref(),
    )?;

    match app_state.lookup_cached_auth_user(&claims.sub).await {
        AuthCacheLookup::Hit {
            username,
            token_version: cached_token_version,
        } => {
            if claims.ver != cached_token_version {
                return Err(AppError::Unauthorized(
                    "登录状态已失效，请重新登录".to_string(),
                ));
            }
            return Ok(AuthUser {
                user_id: claims.sub,
                username,
                token_version: claims.ver,
            });
        }
        AuthCacheLookup::VersionFloor(min_token_version) => {
            if claims.ver < min_token_version {
                return Err(AppError::Unauthorized(
                    "登录状态已失效，请重新登录".to_string(),
                ));
            }
        }
        AuthCacheLookup::Miss => {}
    }

    let row: Option<(String, i64)> =
        sqlx::query_as("SELECT username, token_version FROM users WHERE id = ?1 LIMIT 1")
            .bind(&claims.sub)
            .fetch_optional(&app_state.read_db)
            .await
            .map_err(AppError::Database)?;

    let (username, db_token_version) =
        row.ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    let effective_token_version = app_state
        .set_cached_auth_user(claims.sub.clone(), username.clone(), db_token_version)
        .await;

    if claims.ver != effective_token_version {
        return Err(AppError::Unauthorized(
            "登录状态已失效，请重新登录".to_string(),
        ));
    }

    Ok(AuthUser {
        user_id: claims.sub,
        username,
        token_version: claims.ver,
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
