use std::{sync::Arc, time::Duration as StdDuration};

use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub username: String,
    pub exp: u64,
    pub iat: u64,
    #[serde(default)]
    pub ver: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sid: Option<String>,
}

/// Hash a plaintext password using Argon2id with a cryptographically random salt.
pub fn hash_password(password: &str) -> AppResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    argon2
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|e| AppError::Internal(format!("password hashing failed: {e}")))
}

/// Offload CPU-heavy Argon2id password hashing onto Tokio's blocking thread pool.
pub async fn hash_password_async(password: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || {
        let secret = Zeroizing::new(password);
        hash_password(&secret)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password hashing task panicked: {e}")))?
}

/// Acquire an Argon2id concurrency permit with timeout before running `hash_password` on `spawn_blocking`.
pub async fn hash_password_with_semaphore(
    password: String,
    semaphore: Arc<Semaphore>,
    timeout: StdDuration,
) -> AppResult<String> {
    let permit = tokio::time::timeout(timeout, semaphore.acquire_owned())
        .await
        .map_err(|_| AppError::too_many_requests_with_retry_after("认证服务繁忙，请稍后再试", 5))?
        .map_err(|_| AppError::Internal("argon2 semaphore closed".to_string()))?;

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let secret = Zeroizing::new(password);
        hash_password(&secret)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password hashing task panicked: {e}")))?
}

/// Verify a plaintext password against a stored Argon2id PHC hash string.
pub fn verify_password(password: &str, password_hash: &str) -> AppResult<bool> {
    let parsed_hash = PasswordHash::new(password_hash)
        .map_err(|e| AppError::Internal(format!("invalid password hash format: {e}")))?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed_hash)
        .is_ok())
}

/// Offload CPU-heavy Argon2id password verification onto Tokio's blocking thread pool.
pub async fn verify_password_async(password: String, password_hash: String) -> AppResult<bool> {
    tokio::task::spawn_blocking(move || {
        let secret = Zeroizing::new(password);
        verify_password(&secret, &password_hash)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password verification task panicked: {e}")))?
}

/// Acquire an Argon2id concurrency permit with timeout before running `verify_password` on `spawn_blocking`.
pub async fn verify_password_with_semaphore(
    password: String,
    password_hash: String,
    semaphore: Arc<Semaphore>,
    timeout: StdDuration,
) -> AppResult<bool> {
    let permit = tokio::time::timeout(timeout, semaphore.acquire_owned())
        .await
        .map_err(|_| AppError::too_many_requests_with_retry_after("认证服务繁忙，请稍后再试", 5))?
        .map_err(|_| AppError::Internal("argon2 semaphore closed".to_string()))?;

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let secret = Zeroizing::new(password);
        verify_password(&secret, &password_hash)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password verification task panicked: {e}")))?
}

/// Sign an HS256 JWT containing user ID (`sub`), `username`, `ver` (`token_version`), `iat`, and `exp`.
pub fn sign_jwt(
    user_id: &str,
    username: &str,
    secret: &str,
    expires_days: i64,
) -> AppResult<String> {
    sign_jwt_with_version(user_id, username, 0, secret, expires_days)
}

/// Sign an HS256 JWT pinned to a specific `token_version` (legacy token without `sid`).
pub fn sign_jwt_with_version(
    user_id: &str,
    username: &str,
    token_version: i64,
    secret: &str,
    expires_days: i64,
) -> AppResult<String> {
    sign_jwt_with_session(user_id, username, token_version, None, secret, expires_days)
}

/// Sign an HS256 JWT pinned to a specific `token_version` and optional independent session ID (`sid`).
pub fn sign_jwt_with_session(
    user_id: &str,
    username: &str,
    token_version: i64,
    session_id: Option<&str>,
    secret: &str,
    expires_days: i64,
) -> AppResult<String> {
    let now = Utc::now();
    let clamped_days = expires_days.clamp(1, 365);
    let exp = now + Duration::days(clamped_days);
    let claims = Claims {
        sub: user_id.to_string(),
        username: username.to_string(),
        iat: now.timestamp().max(0) as u64,
        exp: exp.timestamp().max(0) as u64,
        ver: token_version,
        sid: session_id.map(ToString::to_string),
    };

    let encoding_key = EncodingKey::from_secret(secret.as_bytes())
        .map_err(|e| AppError::Internal(format!("JWT sign failed: {e}")))?;
    encode(&Header::new(Algorithm::HS256), &claims, &encoding_key)
        .map_err(|e| AppError::Internal(format!("JWT sign failed: {e}")))
}

/// Verify an HS256 JWT and extract its claims.
pub fn verify_jwt(token: &str, secret: &str) -> AppResult<Claims> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    validation.leeway = 0;
    let decoding_key = DecodingKey::from_secret(secret.as_bytes())
        .map_err(|_| AppError::Unauthorized("未登录或登录已过期".to_string()))?;
    decode::<Claims>(token, &decoding_key, &validation)
        .map(|data| data.claims)
        .map_err(|_| AppError::Unauthorized("未登录或登录已过期".to_string()))
}

/// Verify an HS256 JWT against `primary_secret`, falling back to `previous_secret` during key rotation.
/// Returns `(claims, used_previous_secret)` so callers can proactively re-sign rotated tokens.
pub fn verify_jwt_with_fallback_meta(
    token: &str,
    primary_secret: &str,
    previous_secret: Option<&str>,
) -> AppResult<(Claims, bool)> {
    match verify_jwt(token, primary_secret) {
        Ok(claims) => Ok((claims, false)),
        Err(primary_err) => {
            if let Some(prev) = previous_secret.filter(|p| !p.is_empty() && *p != primary_secret) {
                verify_jwt(token, prev)
                    .map(|claims| (claims, true))
                    .or(Err(primary_err))
            } else {
                Err(primary_err)
            }
        }
    }
}

/// Verify an HS256 JWT against `primary_secret`, falling back to `previous_secret` during key rotation.
pub fn verify_jwt_with_fallback(
    token: &str,
    primary_secret: &str,
    previous_secret: Option<&str>,
) -> AppResult<Claims> {
    verify_jwt_with_fallback_meta(token, primary_secret, previous_secret).map(|(claims, _)| claims)
}

/// Determine whether a validated JWT should be silently refreshed via `POST /api/v1/auth/refresh`:
/// - Always recommend refresh when signed with `JWT_SECRET_PREVIOUS` (completes secret rotation)
///   or when missing a modern `sid` session claim (upgrades legacy tokens).
/// - Otherwise recommend refresh once the token has passed half its lifetime (`remaining <= ttl / 2`)
///   or is within 24 hours of expiring (for multi-day tokens).
pub fn should_refresh_jwt_claims(
    iat: u64,
    exp: u64,
    now_secs: u64,
    max_age_secs: i64,
    has_session_id: bool,
    used_previous_secret: bool,
) -> bool {
    if used_previous_secret || !has_session_id {
        return true;
    }
    let remaining = exp.saturating_sub(now_secs);
    let configured_ttl = max_age_secs.max(1) as u64;
    let token_ttl = if exp > iat { exp - iat } else { configured_ttl };
    let effective_ttl = token_ttl.min(configured_ttl).max(1);
    remaining <= effective_ttl / 2 || (effective_ttl > 86_400 && remaining <= 86_400)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_password_hash_and_verify() {
        let hash = hash_password("Password123!").expect("hash should succeed");
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password("Password123!", &hash).unwrap());
        assert!(!verify_password("WrongPassword", &hash).unwrap());
    }

    #[test]
    fn test_jwt_sign_and_verify_with_version() {
        let secret = "test-jwt-secret-key-with-more-than-32-bytes";
        let token =
            sign_jwt_with_version("user-123", "alice", 3, secret, 7).expect("sign should succeed");
        let claims = verify_jwt(&token, secret).expect("verify should succeed");
        assert_eq!(claims.sub, "user-123");
        assert_eq!(claims.username, "alice");
        assert_eq!(claims.ver, 3);
        assert!(verify_jwt(&token, "wrong-secret").is_err());
    }
}
