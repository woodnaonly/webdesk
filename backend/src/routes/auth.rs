use std::{
    net::SocketAddr,
    sync::{Arc, OnceLock},
};

use axum::{
    extract::{ConnectInfo, State},
    http::{header::SET_COOKIE, HeaderMap},
    routing::{get, post, put},
    Extension, Json, Router,
};
use chrono::Utc;
use regex::Regex;
use uuid::Uuid;

use crate::{
    crypto,
    error::{AppError, AppJson, AppResult},
    middleware::auth::{
        build_auth_cookie_header, build_logout_cookie_header, AuthUser, OptionalAuthUser,
    },
    models::{
        ApiResponse, AppState, AuthResponse, LoginRequest, LogoutResponse, RegisterRequest,
        UpdatePasswordRequest, UpdateProfileRequest, UpdatedResponse, UserProfile, UserRow,
        ARGON2_ACQUIRE_TIMEOUT,
    },
    utils::{extract_client_ip, normalize_rate_limit_ip},
};

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/user/me", get(get_me))
        .route("/user/profile", put(update_profile))
        .route("/user/password", put(update_password))
}

fn username_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{2,32}$").expect("valid username regex"))
}

fn email_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").expect("valid email regex"))
}

/// Pre-generated valid Argon2id PHC hash matching `Argon2::default()` (`m=19456,t=2,p=1`)
/// used to equalize login timing when an account does not exist, without running a synchronous
/// Argon2id derivation on a Tokio worker thread.
const DUMMY_ARGON2_HASH: &str =
    "$argon2id$v=19$m=19456,t=2,p=1$d2ViZGVza19kdW1teV9zYQ$4cQ5p8rK2mN9vX1bL7wZ3qT6yF0hJ4nP8sR2uV5wY1E";

fn dummy_argon2_hash() -> String {
    DUMMY_ARGON2_HASH.to_string()
}

fn validate_avatar_url(raw: &str) -> AppResult<Option<String>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 512 {
        return Err(AppError::BadRequest(
            "头像链接长度不能超过 512 字符".to_string(),
        ));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(AppError::BadRequest("头像链接包含非法字符".to_string()));
    }
    if trimmed.starts_with("/uploads/") {
        if trimmed.contains("..") || trimmed.contains('\\') {
            return Err(AppError::BadRequest("无效的站内头像路径".to_string()));
        }
        return Ok(Some(trimmed.to_string()));
    }
    let is_http_scheme = (trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("http://"))
        || (trimmed.len() > 8 && trimmed[..8].eq_ignore_ascii_case("https://"));
    if is_http_scheme {
        let parsed = url::Url::parse(trimmed)
            .map_err(|_| AppError::BadRequest("头像链接格式不正确".to_string()))?;
        if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
            return Ok(Some(trimmed.to_string()));
        }
    }
    Err(AppError::BadRequest(
        "头像链接仅支持 http://、https:// 或 /uploads/ 路径".to_string(),
    ))
}

fn socket_addr(conn: Option<Extension<ConnectInfo<SocketAddr>>>) -> Option<SocketAddr> {
    conn.map(|Extension(ConnectInfo(addr))| addr)
}

fn validate_username(username: &str) -> AppResult<String> {
    let trimmed = username.trim();
    if !username_regex().is_match(trimmed) {
        return Err(AppError::BadRequest(
            "用户名需为 2~32 位字母、数字、下划线或连字符".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_email(email: Option<String>) -> AppResult<Option<String>> {
    match email {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > 128 || !email_regex().is_match(trimmed) {
                return Err(AppError::BadRequest("邮箱格式不正确".to_string()));
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

const MAX_LOGIN_ACCOUNT_CHARS: usize = 128;
const MAX_LOGIN_ACCOUNT_BYTES: usize = 256;
const MAX_PASSWORD_BYTES: usize = 256;

fn validate_password(password: &str) -> AppResult<()> {
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(AppError::BadRequest(
            "密码长度需在 6~128 位之间".to_string(),
        ));
    }
    let char_count = password.chars().count();
    if !(6..=128).contains(&char_count) {
        return Err(AppError::BadRequest(
            "密码长度需在 6~128 位之间".to_string(),
        ));
    }
    Ok(())
}

async fn register(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    AppJson(req): AppJson<RegisterRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<AuthResponse>>)> {
    let client_ip = extract_client_ip(&req_headers, socket_addr(conn), &state.config);
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    {
        let mut limiter = state.auth_rate_limiter.lock().await;
        if !limiter.check_and_record_register(format!("reg:{rate_ip}")) {
            tracing::warn!(
                event = "auth.register.rate_limited",
                client_ip = %client_ip,
                "Registration rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "注册请求过于频繁，请稍后再试".to_string(),
            ));
        }
    }

    let username = validate_username(&req.username)?;
    let email = validate_optional_email(req.email)?;
    validate_password(&req.password)?;

    let nickname = req
        .nickname
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&username)
        .to_string();

    if nickname.chars().count() > 64 {
        return Err(AppError::BadRequest("昵称长度不能超过 64 位".to_string()));
    }

    let existing_username: Option<String> =
        sqlx::query_scalar("SELECT id FROM users WHERE username = ?1 LIMIT 1")
            .bind(&username)
            .fetch_optional(&state.read_db)
            .await?;
    if existing_username.is_some() {
        return Err(AppError::Conflict("用户名已被注册".to_string()));
    }

    if let Some(ref em) = email {
        let existing_email: Option<String> =
            sqlx::query_scalar("SELECT id FROM users WHERE email = ?1 LIMIT 1")
                .bind(em)
                .fetch_optional(&state.read_db)
                .await?;
        if existing_email.is_some() {
            return Err(AppError::Conflict("邮箱已被注册".to_string()));
        }
    }

    let password_hash = crypto::hash_password_with_semaphore(
        req.password,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();

    let insert_res = sqlx::query(
        r#"
        INSERT INTO users (id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0, ?6, ?7)
        "#,
    )
    .bind(&id)
    .bind(&username)
    .bind(&email)
    .bind(&password_hash)
    .bind(&nickname)
    .bind(&now)
    .bind(&now)
    .execute(&state.db)
    .await;

    if let Err(err) = insert_res {
        if let sqlx::Error::Database(ref db_err) = err {
            if db_err.message().contains("UNIQUE") {
                return Err(AppError::Conflict("用户名或邮箱已被注册".to_string()));
            }
        }
        return Err(AppError::Database(err));
    }

    let token = crypto::sign_jwt_with_version(
        &id,
        &username,
        0,
        &state.config.jwt_secret,
        state.config.jwt_expires_days,
    )?;

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, build_auth_cookie_header(&token, &state.config));

    let profile = UserProfile {
        id,
        username,
        email,
        nickname,
        avatar: None,
        created_at: now,
    };

    tracing::info!(
        event = "auth.register.success",
        user_id = %profile.id,
        username = %profile.username,
        client_ip = %client_ip,
        "User registered successfully"
    );

    Ok((
        headers,
        ApiResponse::ok(AuthResponse {
            token,
            user: profile,
        }),
    ))
}

async fn login(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    AppJson(req): AppJson<LoginRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<AuthResponse>>)> {
    let account = req.account.trim();
    if account.is_empty() || req.password.is_empty() {
        return Err(AppError::BadRequest("请输入账号和密码".to_string()));
    }
    if account.len() > MAX_LOGIN_ACCOUNT_BYTES
        || account.chars().count() > MAX_LOGIN_ACCOUNT_CHARS
        || req.password.len() > MAX_PASSWORD_BYTES
    {
        return Err(AppError::BadRequest(
            "账号或密码长度超出允许范围".to_string(),
        ));
    }

    let client_ip = extract_client_ip(&req_headers, socket_addr(conn), &state.config);
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    {
        let mut limiter = state.auth_rate_limiter.lock().await;
        if !limiter.check_login_ip_and_account(&rate_ip, account) {
            tracing::warn!(
                event = "auth.login.rate_limited",
                account = %account,
                client_ip = %client_ip,
                "Login rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "登录失败次数过多，请稍后再试".to_string(),
            ));
        }
    }

    let user: Option<UserRow> = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at
        FROM users
        WHERE username = ?1 OR email = ?1
        LIMIT 1
        "#,
    )
    .bind(account)
    .fetch_optional(&state.read_db)
    .await?;

    let user = match user {
        Some(u) => u,
        None => {
            // Equalize Argon2id timing side-channel when account does not exist
            if let Err(err @ AppError::TooManyRequests(_)) = crypto::verify_password_with_semaphore(
                req.password,
                dummy_argon2_hash(),
                Arc::clone(&state.argon2_semaphore),
                ARGON2_ACQUIRE_TIMEOUT,
            )
            .await
            {
                return Err(err);
            }
            state
                .auth_rate_limiter
                .lock()
                .await
                .record_login_ip_and_account_failure(&rate_ip, account);
            tracing::warn!(
                event = "auth.login.failed",
                account = %account,
                client_ip = %client_ip,
                reason = "account_not_found",
                "User login failed"
            );
            return Err(AppError::Unauthorized("用户名或密码错误".to_string()));
        }
    };

    let valid = crypto::verify_password_with_semaphore(
        req.password,
        user.password_hash.clone(),
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    if !valid {
        state
            .auth_rate_limiter
            .lock()
            .await
            .record_login_ip_and_account_failure(&rate_ip, account);
        tracing::warn!(
            event = "auth.login.failed",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip,
            reason = "invalid_password",
            "User login failed"
        );
        return Err(AppError::Unauthorized("用户名或密码错误".to_string()));
    }

    state
        .auth_rate_limiter
        .lock()
        .await
        .clear_login_account_failures(&rate_ip, account);

    let token = crypto::sign_jwt_with_version(
        &user.id,
        &user.username,
        user.token_version,
        &state.config.jwt_secret,
        state.config.jwt_expires_days,
    )?;

    tracing::info!(
        event = "auth.login.success",
        user_id = %user.id,
        username = %user.username,
        client_ip = %client_ip,
        "User logged in successfully"
    );

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, build_auth_cookie_header(&token, &state.config));

    Ok((
        headers,
        ApiResponse::ok(AuthResponse {
            token,
            user: user.into(),
        }),
    ))
}

async fn logout(
    State(state): State<Arc<AppState>>,
    OptionalAuthUser(maybe_user): OptionalAuthUser,
) -> AppResult<(HeaderMap, Json<ApiResponse<LogoutResponse>>)> {
    if let Some(auth_user) = maybe_user {
        let now = Utc::now().to_rfc3339();
        let new_token_version: Option<i64> = sqlx::query_scalar(
            "UPDATE users SET token_version = token_version + 1, updated_at = ?1 WHERE id = ?2 RETURNING token_version",
        )
        .bind(&now)
        .bind(&auth_user.user_id)
        .fetch_optional(&state.db)
        .await?;

        if let Some(new_ver) = new_token_version {
            state
                .invalidate_auth_cache_with_version(&auth_user.user_id, new_ver)
                .await;
        } else {
            state.invalidate_auth_cache(&auth_user.user_id).await;
        }

        tracing::info!(
            event = "auth.logout",
            user_id = %auth_user.user_id,
            username = %auth_user.username,
            "User logged out and revoked active token version"
        );
    } else {
        tracing::info!(
            event = "auth.logout.anonymous",
            "Cleared auth cookie for unauthenticated or expired session"
        );
    }

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, build_logout_cookie_header(&state.config));
    Ok((
        headers,
        ApiResponse::ok(LogoutResponse { logged_out: true }),
    ))
}

async fn get_me(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<UserProfile>>> {
    let user: Option<UserRow> = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?;

    let user = user.ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;
    Ok(ApiResponse::ok(user.into()))
}

async fn update_profile(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<UpdateProfileRequest>,
) -> AppResult<Json<ApiResponse<UserProfile>>> {
    let validated_nickname = match req.nickname {
        Some(nick) => {
            let trimmed = nick.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 64 {
                return Err(AppError::BadRequest("昵称长度需在 1~64 位之间".to_string()));
            }
            Some(trimmed.to_string())
        }
        None => None,
    };

    let validated_email = match req.email {
        Some(email_patch) => Some(validate_optional_email(email_patch)?),
        None => None,
    };

    let validated_avatar = match req.avatar {
        Some(None) => Some(None),
        Some(Some(raw)) => Some(validate_avatar_url(&raw)?),
        None => None,
    };

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let mut user: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    if let Some(nick) = validated_nickname {
        user.nickname = nick;
    }

    if let Some(email_opt) = validated_email {
        if let Some(ref em) = email_opt {
            let duplicate: Option<String> =
                sqlx::query_scalar("SELECT id FROM users WHERE email = ?1 AND id != ?2 LIMIT 1")
                    .bind(em)
                    .bind(&user.id)
                    .fetch_optional(&mut *tx)
                    .await?;
            if duplicate.is_some() {
                return Err(AppError::Conflict("该邮箱已被其他账号使用".to_string()));
            }
        }
        user.email = email_opt;
    }

    if let Some(avatar_opt) = validated_avatar {
        user.avatar = avatar_opt;
    }

    let now = Utc::now().to_rfc3339();
    user.updated_at = now.clone();

    let update_res = sqlx::query(
        r#"
        UPDATE users
        SET nickname = ?1, email = ?2, avatar = ?3, updated_at = ?4
        WHERE id = ?5
        "#,
    )
    .bind(&user.nickname)
    .bind(&user.email)
    .bind(&user.avatar)
    .bind(&now)
    .bind(&user.id)
    .execute(&mut *tx)
    .await;

    if let Err(err) = update_res {
        if let sqlx::Error::Database(ref db_err) = err {
            if db_err.message().contains("UNIQUE") {
                return Err(AppError::Conflict("该邮箱已被其他账号使用".to_string()));
            }
        }
        return Err(AppError::Database(err));
    }

    tx.commit().await?;

    state.invalidate_auth_cache(&user.id).await;

    Ok(ApiResponse::ok(user.into()))
}

async fn update_password(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    req_headers: HeaderMap,
    auth: AuthUser,
    AppJson(req): AppJson<UpdatePasswordRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<UpdatedResponse>>)> {
    let client_ip = extract_client_ip(&req_headers, socket_addr(conn), &state.config);
    let rate_ip = normalize_rate_limit_ip(&client_ip);
    {
        let mut limiter = state.auth_rate_limiter.lock().await;
        if !limiter.check_password_change_allowed(&auth.user_id, &rate_ip) {
            tracing::warn!(
                event = "auth.password_change.rate_limited",
                user_id = %auth.user_id,
                username = %auth.username,
                client_ip = %client_ip,
                "Password change rate limit exceeded (429)"
            );
            return Err(AppError::TooManyRequests(
                "密码修改尝试次数过多，请稍后再试".to_string(),
            ));
        }
    }

    if req.current_password.is_empty() || req.current_password.len() > MAX_PASSWORD_BYTES {
        return Err(AppError::BadRequest("当前密码不正确".to_string()));
    }
    validate_password(&req.new_password)?;

    let user: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    let valid = crypto::verify_password_with_semaphore(
        req.current_password,
        user.password_hash,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    if !valid {
        state
            .auth_rate_limiter
            .lock()
            .await
            .record_password_change_failure(&user.id, &rate_ip);
        tracing::warn!(
            event = "auth.password_change.failed",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip,
            reason = "invalid_current_password",
            "User password change failed"
        );
        return Err(AppError::BadRequest("当前密码不正确".to_string()));
    }

    let new_hash = crypto::hash_password_with_semaphore(
        req.new_password,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    let now = Utc::now().to_rfc3339();

    let new_token_version: i64 = sqlx::query_scalar(
        "UPDATE users SET password_hash = ?1, token_version = token_version + 1, updated_at = ?2 WHERE id = ?3 RETURNING token_version",
    )
    .bind(&new_hash)
    .bind(&now)
    .bind(&user.id)
    .fetch_optional(&state.db)
    .await?
    .unwrap_or(user.token_version.saturating_add(1));

    state
        .auth_rate_limiter
        .lock()
        .await
        .clear_password_change_failures(&user.id);
    state
        .invalidate_auth_cache_with_version(&user.id, new_token_version)
        .await;

    tracing::info!(
        event = "auth.password_change.success",
        user_id = %user.id,
        username = %user.username,
        new_token_version = new_token_version,
        "User changed password and revoked previous sessions"
    );

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, build_logout_cookie_header(&state.config));

    Ok((headers, ApiResponse::ok(UpdatedResponse { updated: true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_avatar_url_allows_safe_schemes_and_rejects_xss() {
        assert_eq!(validate_avatar_url("   ").unwrap(), None);
        assert_eq!(
            validate_avatar_url("/uploads/avatar.png").unwrap(),
            Some("/uploads/avatar.png".to_string())
        );
        assert_eq!(
            validate_avatar_url("https://cdn.example.com/u/1.webp").unwrap(),
            Some("https://cdn.example.com/u/1.webp".to_string())
        );
        assert_eq!(
            validate_avatar_url("http://localhost:3000/a.png").unwrap(),
            Some("http://localhost:3000/a.png".to_string())
        );

        for dangerous in [
            "javascript:alert(1)",
            "JAVASCRIPT:alert(document.cookie)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "/uploads/../secret.db",
            "ftp://files.example.com/a.png",
        ] {
            assert!(
                validate_avatar_url(dangerous).is_err(),
                "expected avatar URL {dangerous} to be rejected"
            );
        }
    }

    #[test]
    fn test_dummy_argon2_hash_is_valid_static_phc_and_never_matches() {
        let h = dummy_argon2_hash();
        assert_eq!(h, DUMMY_ARGON2_HASH);
        assert!(h.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"));
        assert!(!crypto::verify_password("Password123!", &h).expect("valid PHC format"));
        assert!(
            !crypto::verify_password("webdesk-dummy-timing-guard-2026", &h)
                .expect("valid PHC format")
        );
    }
}
