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
    },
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

fn extract_client_ip(conn: Option<Extension<ConnectInfo<SocketAddr>>>) -> String {
    conn.map(|Extension(ConnectInfo(addr))| addr.ip().to_string())
        .unwrap_or_else(|| "local".to_string())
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

fn validate_password(password: &str) -> AppResult<()> {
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
    AppJson(req): AppJson<RegisterRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<AuthResponse>>)> {
    let client_ip = extract_client_ip(conn);
    {
        let mut limiter = state.auth_rate_limiter.lock().await;
        if !limiter.check_and_record_register(format!("reg:{client_ip}")) {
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
            .fetch_optional(&state.db)
            .await?;
    if existing_username.is_some() {
        return Err(AppError::Conflict("用户名已被注册".to_string()));
    }

    if let Some(ref em) = email {
        let existing_email: Option<String> =
            sqlx::query_scalar("SELECT id FROM users WHERE email = ?1 LIMIT 1")
                .bind(em)
                .fetch_optional(&state.db)
                .await?;
        if existing_email.is_some() {
            return Err(AppError::Conflict("邮箱已被注册".to_string()));
        }
    }

    let password_hash = crypto::hash_password_async(req.password).await?;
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

    Ok((headers, ApiResponse::ok(AuthResponse { token, user: profile })))
}

async fn login(
    State(state): State<Arc<AppState>>,
    conn: Option<Extension<ConnectInfo<SocketAddr>>>,
    AppJson(req): AppJson<LoginRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<AuthResponse>>)> {
    let account = req.account.trim();
    if account.is_empty() || req.password.is_empty() {
        return Err(AppError::BadRequest("请输入账号和密码".to_string()));
    }

    let client_ip = extract_client_ip(conn);
    let rate_key = format!("login:{client_ip}:{}", account.to_ascii_lowercase());
    {
        let mut limiter = state.auth_rate_limiter.lock().await;
        if !limiter.check_login_allowed(&rate_key) {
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
    .fetch_optional(&state.db)
    .await?;

    let user = match user {
        Some(u) => u,
        None => {
            state
                .auth_rate_limiter
                .lock()
                .await
                .record_login_failure(rate_key);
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

    let valid =
        crypto::verify_password_async(req.password, user.password_hash.clone()).await?;
    if !valid {
        state
            .auth_rate_limiter
            .lock()
            .await
            .record_login_failure(rate_key);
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
        .clear_login_failures(&rate_key);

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
) -> (HeaderMap, Json<ApiResponse<LogoutResponse>>) {
    if let Some(auth_user) = maybe_user {
        let now = Utc::now().to_rfc3339();
        let _ = sqlx::query(
            "UPDATE users SET token_version = token_version + 1, updated_at = ?1 WHERE id = ?2",
        )
        .bind(&now)
        .bind(&auth_user.user_id)
        .execute(&state.db)
        .await;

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
    (headers, ApiResponse::ok(LogoutResponse { logged_out: true }))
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
    .fetch_optional(&state.db)
    .await?;

    let user = user.ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;
    Ok(ApiResponse::ok(user.into()))
}

async fn update_profile(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<UpdateProfileRequest>,
) -> AppResult<Json<ApiResponse<UserProfile>>> {
    let mut user: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    if let Some(nick) = req.nickname {
        let trimmed = nick.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 64 {
            return Err(AppError::BadRequest("昵称长度需在 1~64 位之间".to_string()));
        }
        user.nickname = trimmed.to_string();
    }

    if let Some(email_patch) = req.email {
        let validated = validate_optional_email(email_patch)?;
        if let Some(ref em) = validated {
            let duplicate: Option<String> = sqlx::query_scalar(
                "SELECT id FROM users WHERE email = ?1 AND id != ?2 LIMIT 1",
            )
            .bind(em)
            .bind(&user.id)
            .fetch_optional(&state.db)
            .await?;
            if duplicate.is_some() {
                return Err(AppError::Conflict("邮箱已被其他账号使用".to_string()));
            }
        }
        user.email = validated;
    }

    if let Some(avatar_patch) = req.avatar {
        user.avatar = match avatar_patch {
            None => None,
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    None
                } else if trimmed.len() > 512 {
                    return Err(AppError::BadRequest("头像链接长度不能超过 512 字符".to_string()));
                } else {
                    Some(trimmed.to_string())
                }
            }
        };
    }

    let now = Utc::now().to_rfc3339();
    user.updated_at = now.clone();

    sqlx::query(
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
    .execute(&state.db)
    .await?;

    Ok(ApiResponse::ok(user.into()))
}

async fn update_password(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<UpdatePasswordRequest>,
) -> AppResult<Json<ApiResponse<UpdatedResponse>>> {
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
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    let valid =
        crypto::verify_password_async(req.current_password, user.password_hash).await?;
    if !valid {
        tracing::warn!(
            event = "auth.password_change.failed",
            user_id = %user.id,
            username = %user.username,
            reason = "invalid_current_password",
            "User password change failed"
        );
        return Err(AppError::BadRequest("当前密码不正确".to_string()));
    }

    let new_hash = crypto::hash_password_async(req.new_password).await?;
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        "UPDATE users SET password_hash = ?1, token_version = token_version + 1, updated_at = ?2 WHERE id = ?3",
    )
    .bind(&new_hash)
    .bind(&now)
    .bind(&user.id)
    .execute(&state.db)
    .await?;

    tracing::info!(
        event = "auth.password_change.success",
        user_id = %user.id,
        username = %user.username,
        new_token_version = user.token_version + 1,
        "User changed password and revoked previous sessions"
    );

    Ok(ApiResponse::ok(UpdatedResponse { updated: true }))
}
