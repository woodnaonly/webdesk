use std::{
    net::{IpAddr, Ipv6Addr, SocketAddr},
    path::Path,
    sync::{Arc, OnceLock},
    time::Duration,
};

use axum::{
    extract::{Path as AxumPath, State},
    http::{header, header::SET_COOKIE, HeaderMap, HeaderValue, StatusCode},
    routing::{delete, get, post, put},
    Json, Router,
};
use chrono::{Duration as ChronoDuration, Utc};
use regex::Regex;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    config::RegistrationMode,
    crypto, db,
    error::{reason_codes, AppError, AppJson, AppResult},
    middleware::{
        auth::{
            append_session_hint_headers, build_auth_cookie_header, build_logout_cookie_header,
            AuthUser, LogoutAuthUser, SESSION_EXPIRES_AT_HEADER,
        },
        ClientIp,
    },
    models::{
        is_safe_relative_asset_path, ApiResponse, AppState, AuthPolicyResponse, AuthResponse,
        DeleteAccountRequest, DeleteAccountResponse, DeleteIdResponse, LoginRequest,
        LogoutResponse, RegisterRequest, RevokeOtherSessionsResponse, UpdatePasswordRequest,
        UpdateProfileRequest, UpdatedResponse, UserProfile, UserRow, UserSessionItem,
        UserSessionsResponse, ARGON2_ACQUIRE_TIMEOUT,
    },
};

pub use crate::db::{MAX_ACTIVE_SESSIONS_PER_USER, MAX_SESSIONS_LIST_LIMIT};
pub use crate::infra::rate_limit::AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN;

const PROFILE_WRITE_RATE_LIMIT_PER_MIN: usize = 60;
const LOGOUT_WRITE_RATE_LIMIT_PER_MIN: usize = 60;
const SESSION_WRITE_RATE_LIMIT_PER_MIN: usize = 60;
const SESSION_REFRESH_RATE_LIMIT_PER_MIN: usize = 30;
const MAX_USER_AGENT_CHARS: usize = 256;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/auth/policy", get(get_auth_policy))
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/refresh", post(refresh_session))
        .route("/auth/logout", post(logout))
        .route("/auth/sessions", get(list_sessions))
        .route("/auth/sessions/revoke-others", post(revoke_other_sessions))
        .route("/auth/sessions/{id}", delete(revoke_session))
        .route("/user/me", get(get_me).delete(delete_me))
        .route("/user/profile", put(update_profile))
        .route("/user/password", put(update_password))
}

async fn get_auth_policy(
    State(state): State<Arc<AppState>>,
) -> (HeaderMap, Json<ApiResponse<AuthPolicyResponse>>) {
    let mode = state.runtime_settings.read().await.registration_mode;
    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    (
        headers,
        ApiResponse::ok(AuthPolicyResponse {
            registration_mode: mode,
            allow_registration: mode.allows_registration(),
            invite_code_required: mode.requires_invite_code(),
        }),
    )
}

fn extract_user_agent(headers: &HeaderMap) -> String {
    headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|raw| {
            raw.trim()
                .chars()
                .filter(|c| !c.is_control())
                .take(MAX_USER_AGENT_CHARS)
                .collect::<String>()
        })
        .unwrap_or_default()
}

fn derive_device_label(user_agent: &str) -> String {
    let ua = user_agent.trim();
    if ua.is_empty() {
        return "Unknown Device".to_string();
    }
    let lower = ua.to_ascii_lowercase();

    let browser = if lower.contains("edg/") || lower.contains("edga/") || lower.contains("edgios/")
    {
        Some("Edge")
    } else if lower.contains("opr/") || lower.contains("opera") {
        Some("Opera")
    } else if lower.contains("firefox/") || lower.contains("fxios/") {
        Some("Firefox")
    } else if lower.contains("chrome/") || lower.contains("crios/") {
        Some("Chrome")
    } else if lower.contains("safari/") {
        Some("Safari")
    } else if lower.contains("curl/") {
        Some("curl")
    } else if lower.contains("webdesk") {
        Some("WebDesk Client")
    } else {
        None
    };

    let os = if lower.contains("iphone") || lower.contains("ipad") || lower.contains("ipod") {
        Some("iOS")
    } else if lower.contains("android") {
        Some("Android")
    } else if lower.contains("windows") {
        Some("Windows")
    } else if lower.contains("macintosh") || lower.contains("mac os x") {
        Some("macOS")
    } else if lower.contains("linux") {
        Some("Linux")
    } else {
        None
    };

    match (browser, os) {
        (Some(b), Some(o)) => format!("{b} · {o}"),
        (Some(b), None) => b.to_string(),
        (None, Some(o)) => o.to_string(),
        (None, None) => "Web Client".to_string(),
    }
}

/// Produce a privacy-desensitized IP network prefix for session display:
/// - IPv4 (`a.b.c.d`) -> `a.b.c.0/24`
/// - IPv6 loopback (`::1`) -> `::1/128`; other IPv6 -> `/48` prefix
pub fn format_ip_prefix(raw_ip: &str) -> String {
    let trimmed = raw_ip.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        return "local".to_string();
    }
    let parsed = trimmed
        .parse::<IpAddr>()
        .or_else(|_| trimmed.trim_matches(['[', ']']).parse::<IpAddr>())
        .or_else(|_| trimmed.parse::<SocketAddr>().map(|sa| sa.ip()))
        .ok();

    let Some(ip) = parsed else {
        return "local".to_string();
    };

    let normalized = match ip {
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(v6)),
        IpAddr::V4(v4) => IpAddr::V4(v4),
    };

    match normalized {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            format!("{a}.{b}.{c}.0/24")
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                "::1/128".to_string()
            } else if v6.is_unspecified() {
                "::/128".to_string()
            } else {
                let prefix_bits = u128::from(v6) & (u128::MAX << 80);
                format!("{}/48", Ipv6Addr::from(prefix_bits))
            }
        }
    }
}

fn username_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{2,32}$").expect("valid username regex"))
}

fn email_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").expect("valid email regex"))
}

/// Produce a short non-reversible SHA-256 prefix for logging failed login accounts so that
/// passwords accidentally pasted into the username field are never written to server logs.
fn account_log_fingerprint(account: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(account.trim().to_ascii_lowercase().as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    digest[..12].to_string()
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
        if !is_safe_relative_asset_path(trimmed) {
            return Err(AppError::BadRequest("无效的站内头像路径".to_string()));
        }
        return Ok(Some(trimmed.to_string()));
    }
    let is_http_scheme = (trimmed.len() > 7
        && trimmed
            .as_bytes()
            .get(..7)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"http://")))
        || (trimmed.len() > 8
            && trimmed
                .as_bytes()
                .get(..8)
                .is_some_and(|b| b.eq_ignore_ascii_case(b"https://")));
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

fn validate_username(username: &str) -> AppResult<String> {
    let trimmed = username.trim();
    if !username_regex().is_match(trimmed) {
        return Err(AppError::BadRequest(
            "用户名需为 2~32 位字母、数字、下划线或连字符".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_optional_email(email: Option<String>) -> AppResult<Option<String>> {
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

pub(crate) fn validate_password(password: &str) -> AppResult<()> {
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
    client_ip: ClientIp,
    req_headers: HeaderMap,
    AppJson(req): AppJson<RegisterRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<AuthResponse>>)> {
    let (registration_mode, max_users) = {
        let rs = state.runtime_settings.read().await;
        (rs.registration_mode, rs.max_users)
    };

    if registration_mode == RegistrationMode::Closed {
        tracing::warn!(
            event = "auth.register.disabled",
            client_ip = %client_ip.raw,
            "Rejected registration attempt while registration mode is closed"
        );
        return Err(AppError::registration_disabled(
            "当前服务器已关闭新用户注册",
        ));
    }

    if !state
        .auth_rate_limiter
        .check_and_record_register(format!("reg:{}", client_ip.rate_key))
    {
        tracing::warn!(
            event = "auth.register.rate_limited",
            client_ip = %client_ip.raw,
            "Registration rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "注册请求过于频繁，请稍后再试".to_string(),
        ));
    }

    let normalized_invite_code = req
        .invite_code
        .as_deref()
        .map(db::normalize_invite_code)
        .filter(|s| !s.is_empty());

    if registration_mode == RegistrationMode::InviteOnly {
        let Some(ref code) = normalized_invite_code else {
            return Err(AppError::invite_code_required("当前站点需要邀请码才能注册"));
        };
        if !db::is_plausible_invite_code(code) {
            return Err(AppError::invite_code_invalid(
                "邀请码无效、已被使用或已过期",
            ));
        }
        let precheck_now = db::utc_now_rfc3339();
        if !db::is_invite_code_usable_readonly(&state.read_db, code, &precheck_now).await? {
            return Err(AppError::invite_code_invalid(
                "邀请码无效、已被使用或已过期",
            ));
        }
    }

    if let Some(max_users) = max_users {
        let current_users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&state.read_db)
            .await?;
        if (current_users as u64) >= max_users {
            return Err(AppError::max_users_reached(
                "当前服务器用户数量已达上限，暂不开放新用户注册",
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

    let existing_conflict: Option<String> = sqlx::query_scalar(
        "SELECT id FROM users WHERE username = ?1 OR (?2 IS NOT NULL AND email = ?2) LIMIT 1",
    )
    .bind(&username)
    .bind(&email)
    .fetch_optional(&state.read_db)
    .await?;
    if existing_conflict.is_some() {
        return Err(AppError::user_already_exists("用户名或邮箱已被注册"));
    }

    let password_hash = crypto::hash_password_with_semaphore(
        req.password,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    let id = Uuid::new_v4().to_string();
    let session_id = Uuid::new_v4().to_string();
    let now_dt = Utc::now();
    let now = db::format_utc_rfc3339(now_dt);
    let session_expires_at =
        db::format_utc_rfc3339(now_dt + ChronoDuration::seconds(state.config.jwt_max_age_secs()));
    let user_agent = extract_user_agent(&req_headers);
    let device_label = derive_device_label(&user_agent);
    let ip_prefix = format_ip_prefix(&client_ip.raw);

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let (effective_mode, effective_max_users) = {
        let rs = state.runtime_settings.read().await;
        (rs.registration_mode, rs.max_users)
    };
    if effective_mode == RegistrationMode::Closed {
        let _ = tx.rollback().await;
        return Err(AppError::registration_disabled(
            "当前服务器已关闭新用户注册",
        ));
    }

    if let Some(max_users) = effective_max_users {
        let current_users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&mut *tx)
            .await?;
        if (current_users as u64) >= max_users {
            let _ = tx.rollback().await;
            return Err(AppError::max_users_reached(
                "当前服务器用户数量已达上限，暂不开放新用户注册",
            ));
        }
    }

    let verified_invite_id: Option<String> = if effective_mode == RegistrationMode::InviteOnly {
        let Some(ref code) = normalized_invite_code else {
            let _ = tx.rollback().await;
            return Err(AppError::invite_code_required("当前站点需要邀请码才能注册"));
        };
        if !db::is_plausible_invite_code(code) {
            let _ = tx.rollback().await;
            return Err(AppError::invite_code_invalid(
                "邀请码无效、已被使用或已过期",
            ));
        }
        let Some(invite_id) = db::find_usable_invite_id_tx(&mut tx, code, &now).await? else {
            let _ = tx.rollback().await;
            return Err(AppError::invite_code_invalid(
                "邀请码无效、已被使用或已过期",
            ));
        };
        Some(invite_id)
    } else {
        None
    };

    let role = if state.config.is_bootstrap_admin(&username, email.as_deref()) {
        "admin".to_string()
    } else {
        "user".to_string()
    };

    let insert_res = sqlx::query(
        r#"
        INSERT INTO users (id, username, email, password_hash, nickname, avatar, token_version, role, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0, ?6, ?7, ?8)
        "#,
    )
    .bind(&id)
    .bind(&username)
    .bind(&email)
    .bind(&password_hash)
    .bind(&nickname)
    .bind(&role)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await;

    if let Err(err) = insert_res {
        let _ = tx.rollback().await;
        if let sqlx::Error::Database(ref db_err) = err {
            if db_err.is_unique_violation() {
                return Err(AppError::user_already_exists("用户名或邮箱已被注册"));
            }
        }
        return Err(AppError::Database(err));
    }

    if let Some(ref invite_id) = verified_invite_id {
        let consume_res = sqlx::query(
            r#"
            UPDATE invite_codes
            SET used_by_user_id = ?1, used_by_username = ?2, used_at = ?3
            WHERE id = ?4
              AND used_at IS NULL
              AND revoked_at IS NULL
              AND (expires_at IS NULL OR expires_at > ?3)
            "#,
        )
        .bind(&id)
        .bind(&username)
        .bind(&now)
        .bind(invite_id)
        .execute(&mut *tx)
        .await?;
        if consume_res.rows_affected() != 1 {
            let _ = tx.rollback().await;
            return Err(AppError::invite_code_invalid(
                "邀请码无效、已被使用或已过期",
            ));
        }
    }

    db::create_user_session_tx(
        &mut tx,
        &db::NewUserSession {
            id: &session_id,
            user_id: &id,
            device_label: &device_label,
            user_agent: &user_agent,
            ip_prefix: &ip_prefix,
            now: &now,
            expires_at: &session_expires_at,
        },
        MAX_ACTIVE_SESSIONS_PER_USER,
    )
    .await?;

    tx.commit().await?;

    let token = crypto::sign_jwt_with_session(
        &id,
        &username,
        0,
        Some(&session_id),
        state.config.jwt_secret.as_str(),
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
        role,
        created_at: now,
    };

    tracing::info!(
        event = "auth.register.success",
        user_id = %profile.id,
        username = %profile.username,
        session_id = %session_id,
        client_ip = %client_ip.raw,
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
    client_ip: ClientIp,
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

    let Some(mut attempt_guard) = state
        .auth_rate_limiter
        .try_reserve_login_attempt(&client_ip.rate_key, account)
    else {
        tracing::warn!(
            event = "auth.login.rate_limited",
            account_hash = %account_log_fingerprint(account),
            account_len = account.chars().count(),
            client_ip = %client_ip.raw,
            "Login rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "登录失败次数过多，请稍后再试".to_string(),
        ));
    };

    let user: Option<UserRow> = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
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
            if let Err(err) = crypto::verify_password_with_semaphore(
                req.password,
                dummy_argon2_hash(),
                Arc::clone(&state.argon2_semaphore),
                ARGON2_ACQUIRE_TIMEOUT,
            )
            .await
            {
                if err.is_too_many_requests() {
                    // Transient Argon2 semaphore saturation: drop `attempt_guard` to roll back reservation.
                    return Err(err);
                }
            }
            attempt_guard.commit_failure();
            state.metrics.record_auth_login_failure();
            tracing::warn!(
                event = "auth.login.failed",
                account_hash = %account_log_fingerprint(account),
                account_len = account.chars().count(),
                client_ip = %client_ip.raw,
                reason = "account_not_found",
                "User login failed"
            );
            return Err(AppError::invalid_credentials("用户名或密码错误"));
        }
    };

    if !attempt_guard.attach_user_id(&user.id) {
        tracing::warn!(
            event = "auth.login.rate_limited",
            user_id = %user.id,
            client_ip = %client_ip.raw,
            "Cross-IP canonical user_id login rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "登录失败次数过多，请稍后再试".to_string(),
        ));
    }

    let valid = crypto::verify_password_with_semaphore(
        req.password,
        user.password_hash.clone(),
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    if !valid {
        attempt_guard.commit_failure();
        state.metrics.record_auth_login_failure();
        tracing::warn!(
            event = "auth.login.failed",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip.raw,
            reason = "invalid_password",
            "User login failed"
        );
        return Err(AppError::invalid_credentials("用户名或密码错误"));
    }

    attempt_guard.commit_success();

    if user.disabled_at.is_some() {
        state.metrics.record_auth_login_failure();
        tracing::warn!(
            event = "auth.login.disabled",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip.raw,
            "Rejected login for disabled user account"
        );
        return Err(AppError::account_disabled("账号已被禁用，请联系管理员"));
    }

    if !state
        .auth_rate_limiter
        .check_and_record_login_success(&user.id)
    {
        tracing::warn!(
            event = "auth.login.success_rate_limited",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip.raw,
            limit_per_min = AUTH_LOGIN_SUCCESS_RATE_LIMIT_PER_MIN,
            "Successful login rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "登录操作过于频繁，请稍后再试".to_string(),
        ));
    }

    state.metrics.record_auth_login_success();

    let session_id = Uuid::new_v4().to_string();
    let now_dt = Utc::now();
    let now = db::format_utc_rfc3339(now_dt);
    let session_expires_at =
        db::format_utc_rfc3339(now_dt + ChronoDuration::seconds(state.config.jwt_max_age_secs()));
    let user_agent = extract_user_agent(&req_headers);
    let device_label = derive_device_label(&user_agent);
    let ip_prefix = format_ip_prefix(&client_ip.raw);

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let evicted_session_ids = db::create_user_session_tx(
        &mut tx,
        &db::NewUserSession {
            id: &session_id,
            user_id: &user.id,
            device_label: &device_label,
            user_agent: &user_agent,
            ip_prefix: &ip_prefix,
            now: &now,
            expires_at: &session_expires_at,
        },
        MAX_ACTIVE_SESSIONS_PER_USER,
    )
    .await?;
    tx.commit().await?;

    for evicted_sid in &evicted_session_ids {
        state.invalidate_session_cache(evicted_sid).await;
    }

    let token = crypto::sign_jwt_with_session(
        &user.id,
        &user.username,
        user.token_version,
        Some(&session_id),
        state.config.jwt_secret.as_str(),
        state.config.jwt_expires_days,
    )?;

    tracing::info!(
        event = "auth.login.success",
        user_id = %user.id,
        username = %user.username,
        session_id = %session_id,
        client_ip = %client_ip.raw,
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

async fn refresh_session(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    req_headers: HeaderMap,
    auth: AuthUser,
) -> AppResult<(HeaderMap, Json<ApiResponse<AuthResponse>>)> {
    if !state.write_rate_limiter.check_and_record(
        &format!("session_refresh:user:{}", auth.user_id),
        Duration::from_secs(60),
        SESSION_REFRESH_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "auth.refresh.rate_limited",
            user_id = %auth.user_id,
            username = %auth.username,
            client_ip = %client_ip.raw,
            "Session refresh rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "会话续期过于频繁，请稍后再试".to_string(),
        ));
    }

    let now_dt = Utc::now();
    let now = db::format_utc_rfc3339(now_dt);
    let new_expires_dt = now_dt + ChronoDuration::seconds(state.config.jwt_max_age_secs());
    let new_expires_at = db::format_utc_rfc3339(new_expires_dt);
    let user_agent = extract_user_agent(&req_headers);
    let device_label = if user_agent.is_empty() {
        String::new()
    } else {
        derive_device_label(&user_agent)
    };
    let ip_prefix = format_ip_prefix(&client_ip.raw);

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let Some(user): Option<UserRow> = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        let _ = tx.rollback().await;
        return Err(AppError::Unauthorized("用户不存在或登录已过期".to_string()));
    };

    if user.disabled_at.is_some() {
        let _ = tx.rollback().await;
        state
            .invalidate_auth_cache_disabled(&user.id, user.token_version)
            .await;
        return Err(AppError::account_disabled("账号已被禁用，请联系管理员"));
    }

    if user.token_version != auth.token_version {
        let _ = tx.rollback().await;
        state
            .invalidate_auth_cache_with_version(&user.id, user.token_version)
            .await;
        return Err(AppError::session_revoked("登录状态已失效，请重新登录"));
    }

    let mut evicted_session_ids = Vec::new();
    let effective_session_id = if let Some(ref sid) = auth.session_id {
        let updated = db::refresh_user_session_tx(
            &mut tx,
            sid,
            &user.id,
            &device_label,
            &user_agent,
            &ip_prefix,
            &now,
            &new_expires_at,
        )
        .await?;
        if !updated {
            let _ = tx.rollback().await;
            state.invalidate_session_cache(sid).await;
            return Err(AppError::session_revoked("当前会话已失效，请重新登录"));
        }
        sid.clone()
    } else {
        // Seamlessly upgrade legacy JWTs without `sid` into tracked device sessions.
        let new_sid = Uuid::new_v4().to_string();
        let fallback_label = if device_label.is_empty() {
            derive_device_label(&user_agent)
        } else {
            device_label.clone()
        };
        evicted_session_ids = db::create_user_session_tx(
            &mut tx,
            &db::NewUserSession {
                id: &new_sid,
                user_id: &user.id,
                device_label: &fallback_label,
                user_agent: &user_agent,
                ip_prefix: &ip_prefix,
                now: &now,
                expires_at: &new_expires_at,
            },
            MAX_ACTIVE_SESSIONS_PER_USER,
        )
        .await?;
        new_sid
    };

    tx.commit().await?;

    for evicted_sid in &evicted_session_ids {
        state.invalidate_session_cache(evicted_sid).await;
    }
    let _ = state
        .set_cached_session(
            effective_session_id.clone(),
            user.id.clone(),
            new_expires_dt,
            true,
        )
        .await;

    let token = crypto::sign_jwt_with_session(
        &user.id,
        &user.username,
        user.token_version,
        Some(&effective_session_id),
        state.config.jwt_secret.as_str(),
        state.config.jwt_expires_days,
    )?;

    tracing::info!(
        event = "auth.refresh.success",
        user_id = %user.id,
        username = %user.username,
        session_id = %effective_session_id,
        upgraded_legacy = auth.session_id.is_none(),
        rotated_secret = auth.used_previous_secret,
        client_ip = %client_ip.raw,
        "Sliding session refreshed successfully"
    );

    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(SET_COOKIE, build_auth_cookie_header(&token, &state.config));
    if let Ok(exp_val) = HeaderValue::from_str(&new_expires_dt.timestamp().max(0).to_string()) {
        headers.insert(SESSION_EXPIRES_AT_HEADER, exp_val);
    }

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
    client_ip: ClientIp,
    LogoutAuthUser(maybe_user): LogoutAuthUser,
) -> AppResult<(HeaderMap, Json<ApiResponse<LogoutResponse>>)> {
    let rate_key = match maybe_user.as_ref() {
        Some(u) => format!("logout:user:{}", u.user_id),
        None => format!("logout:ip:{}", client_ip.rate_key),
    };
    if !state.write_rate_limiter.check_and_record(
        &rate_key,
        Duration::from_secs(60),
        LOGOUT_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "auth.logout.rate_limited",
            subject = %rate_key,
            "Logout rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "登出请求过于频繁，请稍后再试".to_string(),
        ));
    }

    if let Some(auth_user) = maybe_user {
        let now = db::utc_now_rfc3339();
        if let Some(ref sid) = auth_user.session_id {
            sqlx::query(
                "UPDATE user_sessions SET revoked_at = ?1 WHERE id = ?2 AND user_id = ?3 AND revoked_at IS NULL",
            )
            .bind(&now)
            .bind(sid)
            .bind(&auth_user.user_id)
            .execute(&state.db)
            .await?;

            state.invalidate_session_cache(sid).await;

            tracing::info!(
                event = "auth.logout",
                user_id = %auth_user.user_id,
                username = %auth_user.username,
                session_id = %sid,
                "User logged out current device session"
            );
        } else {
            let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
            let new_token_version: Option<i64> = sqlx::query_scalar(
                "UPDATE users SET token_version = token_version + 1, updated_at = ?1 WHERE id = ?2 RETURNING token_version",
            )
            .bind(&now)
            .bind(&auth_user.user_id)
            .fetch_optional(&mut *tx)
            .await?;

            sqlx::query(
                "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
            )
            .bind(&now)
            .bind(&auth_user.user_id)
            .execute(&mut *tx)
            .await?;

            tx.commit().await?;

            if let Some(new_ver) = new_token_version {
                state
                    .invalidate_auth_cache_with_version(&auth_user.user_id, new_ver)
                    .await;
            } else {
                state.invalidate_auth_cache(&auth_user.user_id).await;
            }
            state
                .invalidate_user_sessions_cache(&auth_user.user_id, None, &[])
                .await;

            tracing::info!(
                event = "auth.logout",
                user_id = %auth_user.user_id,
                username = %auth_user.username,
                "User logged out legacy token and revoked active token version and all sessions"
            );
        }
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

async fn list_sessions(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<UserSessionsResponse>>> {
    let now = db::utc_now_rfc3339();
    let rows =
        db::list_active_user_sessions(&state.read_db, &auth.user_id, &now, MAX_SESSIONS_LIST_LIMIT)
            .await?;

    let items = rows
        .into_iter()
        .map(|row| {
            let is_current = auth.session_id.as_deref() == Some(row.id.as_str());
            UserSessionItem {
                id: row.id,
                device_label: row.device_label,
                user_agent: row.user_agent,
                ip_prefix: row.ip_prefix,
                created_at: row.created_at,
                last_seen_at: row.last_seen_at,
                expires_at: row.expires_at,
                is_current,
            }
        })
        .collect();

    Ok(ApiResponse::ok(UserSessionsResponse { items }))
}

async fn revoke_session(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<(HeaderMap, Json<ApiResponse<DeleteIdResponse>>)> {
    if !state.write_rate_limiter.check_and_record(
        &format!("session_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        SESSION_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        return Err(AppError::TooManyRequests(
            "会话操作过于频繁，请稍后再试".to_string(),
        ));
    }

    let session_id = raw_id.trim();
    if session_id.is_empty() {
        return Err(AppError::NotFound("会话不存在或已注销".to_string()));
    }

    let now = db::utc_now_rfc3339();
    let res = sqlx::query(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE id = ?2 AND user_id = ?3 AND revoked_at IS NULL AND expires_at > ?1",
    )
    .bind(&now)
    .bind(session_id)
    .bind(&auth.user_id)
    .execute(&state.db)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("会话不存在或已注销".to_string()));
    }

    state.invalidate_session_cache(session_id).await;

    tracing::info!(
        event = "auth.sessions.revoked",
        user_id = %auth.user_id,
        revoked_session_id = %session_id,
        "User revoked specific device session"
    );

    let mut headers = HeaderMap::new();
    if auth.session_id.as_deref() == Some(session_id) {
        headers.insert(SET_COOKIE, build_logout_cookie_header(&state.config));
    }

    Ok((
        headers,
        ApiResponse::ok(DeleteIdResponse {
            deleted: true,
            id: session_id.to_string(),
        }),
    ))
}

async fn revoke_other_sessions(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<RevokeOtherSessionsResponse>>> {
    if !state.write_rate_limiter.check_and_record(
        &format!("session_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        SESSION_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        return Err(AppError::TooManyRequests(
            "会话操作过于频繁，请稍后再试".to_string(),
        ));
    }

    let now = db::utc_now_rfc3339();
    let revoked_ids: Vec<String> = if let Some(ref current_sid) = auth.session_id {
        sqlx::query_scalar(
            r#"
            UPDATE user_sessions
            SET revoked_at = ?1
            WHERE user_id = ?2 AND id != ?3 AND revoked_at IS NULL AND expires_at > ?1
            RETURNING id
            "#,
        )
        .bind(&now)
        .bind(&auth.user_id)
        .bind(current_sid)
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_scalar(
            r#"
            UPDATE user_sessions
            SET revoked_at = ?1
            WHERE user_id = ?2 AND revoked_at IS NULL AND expires_at > ?1
            RETURNING id
            "#,
        )
        .bind(&now)
        .bind(&auth.user_id)
        .fetch_all(&state.db)
        .await?
    };

    let revoked_count = revoked_ids.len() as u64;
    state
        .invalidate_user_sessions_cache(&auth.user_id, auth.session_id.as_deref(), &revoked_ids)
        .await;

    tracing::info!(
        event = "auth.sessions.revoke_others",
        user_id = %auth.user_id,
        revoked_count = revoked_count,
        "User revoked all other active device sessions"
    );

    Ok(ApiResponse::ok(RevokeOtherSessionsResponse {
        revoked_count,
    }))
}

async fn get_me(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<(HeaderMap, Json<ApiResponse<UserProfile>>)> {
    let user: Option<UserRow> = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?;

    let user = user.ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;
    let mut headers = HeaderMap::new();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    append_session_hint_headers(
        &mut headers,
        auth.token_iat,
        auth.token_exp,
        auth.session_id.is_some(),
        auth.used_previous_secret,
        &state.config,
    );
    Ok((headers, ApiResponse::ok(user.into())))
}

async fn delete_me(
    State(state): State<Arc<AppState>>,
    client_ip: ClientIp,
    auth: AuthUser,
    AppJson(req): AppJson<DeleteAccountRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<DeleteAccountResponse>>)> {
    let Some(attempt_guard) = state
        .auth_rate_limiter
        .try_reserve_password_attempt(&auth.user_id, &client_ip.rate_key)
    else {
        tracing::warn!(
            event = "auth.delete_account.rate_limited",
            user_id = %auth.user_id,
            username = %auth.username,
            client_ip = %client_ip.raw,
            "Account deletion password verification rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "密码验证尝试次数过多，请稍后再试".to_string(),
        ));
    };

    if req.current_password.is_empty() || req.current_password.len() > MAX_PASSWORD_BYTES {
        attempt_guard.commit_failure();
        return Err(AppError::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVALID_CREDENTIALS,
            "当前密码不正确",
        ));
    }

    let user: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    if user.token_version != auth.token_version {
        return Err(AppError::session_revoked("会话已失效，请重新登录"));
    }

    let valid = crypto::verify_password_with_semaphore(
        req.current_password,
        user.password_hash,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    if !valid {
        attempt_guard.commit_failure();
        tracing::warn!(
            event = "auth.delete_account.failed",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip.raw,
            reason = "invalid_current_password",
            "User self-service account deletion failed"
        );
        return Err(AppError::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVALID_CREDENTIALS,
            "当前密码不正确",
        ));
    }

    attempt_guard.commit_success();

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    let current_ver: Option<i64> =
        sqlx::query_scalar("SELECT token_version FROM users WHERE id = ?1 LIMIT 1")
            .bind(&user.id)
            .fetch_optional(&mut *tx)
            .await?;

    if current_ver != Some(auth.token_version) {
        let _ = tx.rollback().await;
        return Err(AppError::session_revoked("会话已失效，请重新登录"));
    }

    let now = db::utc_now_rfc3339();
    if let Some(ref sid) = auth.session_id {
        if !db::is_session_active_tx(&mut tx, sid, &user.id, &now).await? {
            let _ = tx.rollback().await;
            state.invalidate_session_cache(sid).await;
            return Err(AppError::session_revoked("当前会话已失效，请重新登录"));
        }
    }

    let owned_uploads: Vec<(String, String)> =
        sqlx::query_as("SELECT id, filename FROM uploads WHERE user_id = ?1")
            .bind(&user.id)
            .fetch_all(&mut *tx)
            .await?;

    sqlx::query(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
    )
    .bind(&now)
    .bind(&user.id)
    .execute(&mut *tx)
    .await?;

    // Detach uploads explicitly for physical reclamation (in addition to ON DELETE SET NULL)
    sqlx::query("UPDATE uploads SET user_id = NULL WHERE user_id = ?1")
        .bind(&user.id)
        .execute(&mut *tx)
        .await?;

    let deleted_res = sqlx::query("DELETE FROM users WHERE id = ?1 AND token_version = ?2")
        .bind(&user.id)
        .bind(auth.token_version)
        .execute(&mut *tx)
        .await?;

    if deleted_res.rows_affected() == 0 {
        let _ = tx.rollback().await;
        return Err(AppError::session_revoked("会话已失效，请重新登录"));
    }

    tx.commit().await?;

    state
        .auth_rate_limiter
        .clear_password_change_failures(&user.id);
    state
        .invalidate_auth_cache_with_version(&user.id, auth.token_version.saturating_add(1))
        .await;
    state
        .invalidate_user_sessions_cache(&user.id, None, &[])
        .await;

    // Best-effort immediate physical cleanup for the deleted user's uploads; any file that fails
    // to unlink stays as `user_id IS NULL` so background `cleanup_orphan_uploads` will retry cleanly.
    if !owned_uploads.is_empty() {
        let upload_dir = Path::new(&state.config.upload_dir);
        let mut unlinked_ids = Vec::new();
        for (upload_id, filename) in owned_uploads {
            let mut physically_gone = true;
            if let Some(safe_name) = Path::new(&filename).file_name() {
                let file_path = upload_dir.join(safe_name);
                if let Err(err) = tokio::fs::remove_file(&file_path).await {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        physically_gone = false;
                        tracing::warn!(
                            error = %err,
                            upload_id = %upload_id,
                            path = %file_path.display(),
                            "Failed to delete physical upload file during account deletion; deferred to orphan cleanup"
                        );
                    }
                }
            }
            if physically_gone {
                unlinked_ids.push(upload_id);
            }
        }

        if !unlinked_ids.is_empty() {
            if let Ok(mut cleanup_tx) = state.db.begin_with("BEGIN IMMEDIATE").await {
                for upload_id in &unlinked_ids {
                    let _ = sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id IS NULL")
                        .bind(upload_id)
                        .execute(&mut *cleanup_tx)
                        .await;
                }
                let _ = cleanup_tx.commit().await;
            }
        }
    }

    tracing::info!(
        event = "auth.delete_account.success",
        user_id = %user.id,
        username = %user.username,
        client_ip = %client_ip.raw,
        "User permanently deleted their account and revoked sessions"
    );

    let mut headers = HeaderMap::new();
    headers.insert(SET_COOKIE, build_logout_cookie_header(&state.config));

    Ok((
        headers,
        ApiResponse::ok(DeleteAccountResponse { deleted: true }),
    ))
}

async fn update_profile(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppJson(req): AppJson<UpdateProfileRequest>,
) -> AppResult<Json<ApiResponse<UserProfile>>> {
    if !state.write_rate_limiter.check_and_record(
        &format!("profile_write:user:{}", auth.user_id),
        Duration::from_secs(60),
        PROFILE_WRITE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "auth.profile_update.rate_limited",
            user_id = %auth.user_id,
            "Profile update rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "资料修改过于频繁，请稍后再试".to_string(),
        ));
    }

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
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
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

    let now = db::utc_now_rfc3339();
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
            if db_err.is_unique_violation() {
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
    client_ip: ClientIp,
    auth: AuthUser,
    AppJson(req): AppJson<UpdatePasswordRequest>,
) -> AppResult<(HeaderMap, Json<ApiResponse<UpdatedResponse>>)> {
    let Some(attempt_guard) = state
        .auth_rate_limiter
        .try_reserve_password_attempt(&auth.user_id, &client_ip.rate_key)
    else {
        tracing::warn!(
            event = "auth.password_change.rate_limited",
            user_id = %auth.user_id,
            username = %auth.username,
            client_ip = %client_ip.raw,
            "Password change rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "密码修改尝试次数过多，请稍后再试".to_string(),
        ));
    };

    if req.current_password.is_empty() || req.current_password.len() > MAX_PASSWORD_BYTES {
        attempt_guard.commit_failure();
        return Err(AppError::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVALID_CREDENTIALS,
            "当前密码不正确",
        ));
    }
    validate_password(&req.new_password)?;

    let user: UserRow = sqlx::query_as(
        r#"
        SELECT id, username, email, password_hash, nickname, avatar, token_version, role, disabled_at, disabled_reason, created_at, updated_at
        FROM users
        WHERE id = ?1
        LIMIT 1
        "#,
    )
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("用户不存在或登录已过期".to_string()))?;

    if user.token_version != auth.token_version {
        return Err(AppError::session_revoked(
            "会话已失效，请重新登录后再修改密码",
        ));
    }

    let valid = crypto::verify_password_with_semaphore(
        req.current_password,
        user.password_hash,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    if !valid {
        attempt_guard.commit_failure();
        tracing::warn!(
            event = "auth.password_change.failed",
            user_id = %user.id,
            username = %user.username,
            client_ip = %client_ip.raw,
            reason = "invalid_current_password",
            "User password change failed"
        );
        return Err(AppError::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVALID_CREDENTIALS,
            "当前密码不正确",
        ));
    }

    attempt_guard.commit_success();

    let new_hash = crypto::hash_password_with_semaphore(
        req.new_password,
        Arc::clone(&state.argon2_semaphore),
        ARGON2_ACQUIRE_TIMEOUT,
    )
    .await?;
    let now = db::utc_now_rfc3339();

    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    if let Some(ref sid) = auth.session_id {
        if !db::is_session_active_tx(&mut tx, sid, &user.id, &now).await? {
            let _ = tx.rollback().await;
            state.invalidate_session_cache(sid).await;
            return Err(AppError::session_revoked(
                "当前会话已失效，请重新登录后再修改密码",
            ));
        }
    }

    let Some(new_token_version): Option<i64> = sqlx::query_scalar(
        "UPDATE users SET password_hash = ?1, token_version = token_version + 1, updated_at = ?2 WHERE id = ?3 AND token_version = ?4 RETURNING token_version",
    )
    .bind(&new_hash)
    .bind(&now)
    .bind(&user.id)
    .bind(auth.token_version)
    .fetch_optional(&mut *tx)
    .await?
    else {
        let _ = tx.rollback().await;
        return Err(AppError::session_revoked(
            "会话已失效，请重新登录后再修改密码",
        ));
    };

    sqlx::query(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
    )
    .bind(&now)
    .bind(&user.id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    state
        .auth_rate_limiter
        .clear_password_change_failures(&user.id);
    state
        .invalidate_auth_cache_with_version(&user.id, new_token_version)
        .await;
    state
        .invalidate_user_sessions_cache(&user.id, None, &[])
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

    #[test]
    fn test_account_log_fingerprint_redacts_raw_input() {
        let fp1 = account_log_fingerprint("MySecretPassword123!");
        let fp2 = account_log_fingerprint("mysecretpassword123!");
        assert_eq!(fp1.len(), 12);
        assert_eq!(fp1, fp2);
        assert!(!fp1.contains("Secret"));
        assert!(!fp1.contains("Password"));
    }
}
