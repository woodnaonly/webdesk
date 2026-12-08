use std::sync::Arc;

use axum::{
    extract::{FromRef, FromRequestParts},
    http::{header, request::Parts, HeaderValue},
};
use axum_extra::extract::CookieJar;

use crate::{config::AppConfig, crypto, error::AppError, models::AppState};

pub const AUTH_COOKIE_NAME: &str = "webdesk_token";

#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: String,
    pub username: String,
}

#[derive(Debug, Clone)]
pub struct OptionalAuthUser(pub Option<AuthUser>);

/// Extract JWT token from `Authorization: Bearer <token>` first,
/// falling back to the `webdesk_token` HttpOnly cookie.
fn extract_token_from_parts(parts: &Parts) -> Option<String> {
    if let Some(auth_header) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth_header.trim();
        if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            let token = trimmed[7..].trim();
            if !token.is_empty() {
                return Some(token.to_string());
            }
        }
    }

    let jar = CookieJar::from_headers(&parts.headers);
    if let Some(cookie) = jar.get(AUTH_COOKIE_NAME) {
        let token = cookie.value().trim();
        if !token.is_empty() {
            return Some(token.to_string());
        }
    }

    None
}

async fn verify_token_and_version(
    token: &str,
    app_state: &AppState,
) -> Result<AuthUser, AppError> {
    let claims = crypto::verify_jwt(token, &app_state.config.jwt_secret)?;

    let row: Option<(String, i64)> = sqlx::query_as(
        "SELECT username, token_version FROM users WHERE id = ?1 LIMIT 1",
    )
    .bind(&claims.sub)
    .fetch_optional(&app_state.db)
    .await
    .map_err(AppError::Database)?;

    let (username, db_token_version) =
        row.ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    if claims.ver != db_token_version {
        return Err(AppError::Unauthorized("登录状态已失效，请重新登录".to_string()));
    }

    Ok(AuthUser {
        user_id: claims.sub,
        username,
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
        let token = extract_token_from_parts(parts)
            .ok_or_else(|| AppError::Unauthorized("未登录或登录已过期".to_string()))?;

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
        let Some(token) = extract_token_from_parts(parts) else {
            return Ok(OptionalAuthUser(None));
        };

        let user = verify_token_and_version(&token, &app_state).await.ok();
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
