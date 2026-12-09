use axum::{
    body::Bytes,
    extract::{
        multipart::{Multipart, MultipartRejection},
        rejection::{BytesRejection, JsonRejection, QueryRejection},
        FromRequest, FromRequestParts, Query, Request,
    },
    http::{header, request::Parts, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{de::DeserializeOwned, Serialize};
use thiserror::Error;

/// Canonical stable machine-readable error codes synchronized with `@webdesk/shared`
/// `API_ERROR_REASON_CODES` (verified by `backend/tests/contract_parity.rs`).
pub mod reason_codes {
    pub const BAD_REQUEST: &str = "BAD_REQUEST";
    pub const VALIDATION_FAILED: &str = "VALIDATION_FAILED";
    pub const UNAUTHORIZED: &str = "UNAUTHORIZED";
    pub const INVALID_CREDENTIALS: &str = "INVALID_CREDENTIALS";
    pub const SESSION_REVOKED: &str = "SESSION_REVOKED";
    pub const FORBIDDEN: &str = "FORBIDDEN";
    pub const ADMIN_REQUIRED: &str = "ADMIN_REQUIRED";
    pub const ACCOUNT_DISABLED: &str = "ACCOUNT_DISABLED";
    pub const ADMIN_SELF_ACTION_FORBIDDEN: &str = "ADMIN_SELF_ACTION_FORBIDDEN";
    pub const LAST_ADMIN_PROTECTED: &str = "LAST_ADMIN_PROTECTED";
    pub const REGISTRATION_DISABLED: &str = "REGISTRATION_DISABLED";
    pub const INVITE_CODE_REQUIRED: &str = "INVITE_CODE_REQUIRED";
    pub const INVITE_CODE_INVALID: &str = "INVITE_CODE_INVALID";
    pub const MAX_USERS_REACHED: &str = "MAX_USERS_REACHED";
    pub const NOT_FOUND: &str = "NOT_FOUND";
    pub const CONFLICT: &str = "CONFLICT";
    pub const USER_ALREADY_EXISTS: &str = "USER_ALREADY_EXISTS";
    pub const CONFIG_VERSION_CONFLICT: &str = "CONFIG_VERSION_CONFLICT";
    pub const PAYLOAD_TOO_LARGE: &str = "PAYLOAD_TOO_LARGE";
    pub const QUOTA_EXCEEDED: &str = "QUOTA_EXCEEDED";
    pub const UNPROCESSABLE_ENTITY: &str = "UNPROCESSABLE_ENTITY";
    pub const TOO_MANY_REQUESTS: &str = "TOO_MANY_REQUESTS";
    pub const INTERNAL_SERVER_ERROR: &str = "INTERNAL_SERVER_ERROR";
    pub const BAD_GATEWAY: &str = "BAD_GATEWAY";
    pub const SERVICE_UNAVAILABLE: &str = "SERVICE_UNAVAILABLE";
    pub const DATABASE_BUSY: &str = "DATABASE_BUSY";
}

#[derive(Debug, Error)]
pub enum AppError {
    #[error("{0}")]
    BadRequest(String),

    #[error("{0}")]
    Unauthorized(String),

    #[error("{0}")]
    Forbidden(String),

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Conflict(String),

    #[error("{0}")]
    PayloadTooLarge(String),

    #[error("{0}")]
    UnprocessableEntity(String),

    #[error("{0}")]
    TooManyRequests(String),

    #[error("{message}")]
    TooManyRequestsWithRetryAfter {
        message: String,
        retry_after_secs: u64,
    },

    #[error("{0}")]
    BadGateway(String),

    #[error("数据库错误: {0}")]
    Database(#[from] sqlx::Error),

    #[error("内部服务器错误: {0}")]
    Internal(String),

    #[error("{message}")]
    Coded {
        status: StatusCode,
        error_code: &'static str,
        message: String,
    },
}

#[derive(Debug, Serialize)]
pub struct ApiErrorBody {
    pub code: u16,
    pub message: String,
    #[serde(rename = "errorCode")]
    pub error_code: &'static str,
}

fn is_sqlite_transient_busy(err: &sqlx::Error) -> bool {
    match err {
        sqlx::Error::PoolTimedOut => true,
        sqlx::Error::Database(db_err) => {
            if let Some(code) = db_err.code() {
                // SQLITE_BUSY (5), SQLITE_LOCKED (6), and extended busy/locked codes
                if matches!(code.as_ref(), "5" | "6" | "261" | "517" | "773" | "262") {
                    return true;
                }
            }
            let msg = db_err.message().to_ascii_lowercase();
            msg.contains("database is locked") || msg.contains("database table is locked")
        }
        _ => false,
    }
}

impl AppError {
    pub fn with_code(
        status: StatusCode,
        error_code: &'static str,
        message: impl Into<String>,
    ) -> Self {
        Self::Coded {
            status,
            error_code,
            message: message.into(),
        }
    }

    pub fn validation_failed(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::VALIDATION_FAILED,
            message,
        )
    }

    pub fn invalid_credentials(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::UNAUTHORIZED,
            reason_codes::INVALID_CREDENTIALS,
            message,
        )
    }

    pub fn session_revoked(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::UNAUTHORIZED,
            reason_codes::SESSION_REVOKED,
            message,
        )
    }

    pub fn admin_required(message: impl Into<String>) -> Self {
        Self::with_code(StatusCode::FORBIDDEN, reason_codes::ADMIN_REQUIRED, message)
    }

    pub fn account_disabled(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::FORBIDDEN,
            reason_codes::ACCOUNT_DISABLED,
            message,
        )
    }

    pub fn admin_self_action_forbidden(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::ADMIN_SELF_ACTION_FORBIDDEN,
            message,
        )
    }

    pub fn last_admin_protected(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::CONFLICT,
            reason_codes::LAST_ADMIN_PROTECTED,
            message,
        )
    }

    pub fn registration_disabled(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::FORBIDDEN,
            reason_codes::REGISTRATION_DISABLED,
            message,
        )
    }

    pub fn invite_code_required(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVITE_CODE_REQUIRED,
            message,
        )
    }

    pub fn invite_code_invalid(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::BAD_REQUEST,
            reason_codes::INVITE_CODE_INVALID,
            message,
        )
    }

    pub fn max_users_reached(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::FORBIDDEN,
            reason_codes::MAX_USERS_REACHED,
            message,
        )
    }

    pub fn user_already_exists(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::CONFLICT,
            reason_codes::USER_ALREADY_EXISTS,
            message,
        )
    }

    pub fn config_version_conflict(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::CONFLICT,
            reason_codes::CONFIG_VERSION_CONFLICT,
            message,
        )
    }

    pub fn quota_exceeded(message: impl Into<String>) -> Self {
        Self::with_code(
            StatusCode::PAYLOAD_TOO_LARGE,
            reason_codes::QUOTA_EXCEEDED,
            message,
        )
    }

    pub fn quota_exceeded_with_status(status: StatusCode, message: impl Into<String>) -> Self {
        Self::with_code(status, reason_codes::QUOTA_EXCEEDED, message)
    }

    pub fn too_many_requests_with_retry_after(
        message: impl Into<String>,
        retry_after_secs: u64,
    ) -> Self {
        Self::TooManyRequestsWithRetryAfter {
            message: message.into(),
            retry_after_secs: retry_after_secs.max(1),
        }
    }

    pub fn is_too_many_requests(&self) -> bool {
        matches!(
            self,
            AppError::TooManyRequests(_)
                | AppError::TooManyRequestsWithRetryAfter { .. }
                | AppError::Coded {
                    status: StatusCode::TOO_MANY_REQUESTS,
                    ..
                }
        )
    }

    pub fn status_code(&self) -> StatusCode {
        match self {
            AppError::BadRequest(_) => StatusCode::BAD_REQUEST,
            AppError::Unauthorized(_) => StatusCode::UNAUTHORIZED,
            AppError::Forbidden(_) => StatusCode::FORBIDDEN,
            AppError::NotFound(_) => StatusCode::NOT_FOUND,
            AppError::Conflict(_) => StatusCode::CONFLICT,
            AppError::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            AppError::UnprocessableEntity(_) => StatusCode::UNPROCESSABLE_ENTITY,
            AppError::TooManyRequests(_) | AppError::TooManyRequestsWithRetryAfter { .. } => {
                StatusCode::TOO_MANY_REQUESTS
            }
            AppError::BadGateway(_) => StatusCode::BAD_GATEWAY,
            AppError::Database(err) if is_sqlite_transient_busy(err) => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            AppError::Database(_) | AppError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
            AppError::Coded { status, .. } => *status,
        }
    }

    pub fn error_code(&self) -> &'static str {
        match self {
            AppError::BadRequest(_) => reason_codes::BAD_REQUEST,
            AppError::Unauthorized(_) => reason_codes::UNAUTHORIZED,
            AppError::Forbidden(_) => reason_codes::FORBIDDEN,
            AppError::NotFound(_) => reason_codes::NOT_FOUND,
            AppError::Conflict(_) => reason_codes::CONFLICT,
            AppError::PayloadTooLarge(_) => reason_codes::PAYLOAD_TOO_LARGE,
            AppError::UnprocessableEntity(_) => reason_codes::UNPROCESSABLE_ENTITY,
            AppError::TooManyRequests(_) | AppError::TooManyRequestsWithRetryAfter { .. } => {
                reason_codes::TOO_MANY_REQUESTS
            }
            AppError::BadGateway(_) => reason_codes::BAD_GATEWAY,
            AppError::Database(err) if is_sqlite_transient_busy(err) => reason_codes::DATABASE_BUSY,
            AppError::Database(_) | AppError::Internal(_) => reason_codes::INTERNAL_SERVER_ERROR,
            AppError::Coded { error_code, .. } => error_code,
        }
    }

    pub fn client_message(&self) -> String {
        match self {
            AppError::BadGateway(detail) => {
                tracing::warn!(detail = %detail, "Upstream gateway error");
                "上游服务请求失败，请稍后重试".to_string()
            }
            AppError::Database(err) if is_sqlite_transient_busy(err) => {
                tracing::warn!(error = %err, "Database temporarily busy or pool timed out (503)");
                "数据库服务繁忙，请稍后重试".to_string()
            }
            AppError::Database(err) => {
                tracing::error!(error = %err, "Database error");
                "服务器内部错误".to_string()
            }
            AppError::Internal(msg) => {
                tracing::error!(error = %msg, "Internal server error");
                "服务器内部错误".to_string()
            }
            AppError::Coded { message, .. } => message.clone(),
            other => other.to_string(),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = self.status_code();
        let error_code = self.error_code();
        let retry_after = match &self {
            AppError::TooManyRequestsWithRetryAfter {
                retry_after_secs, ..
            } => HeaderValue::from_str(&retry_after_secs.max(&1).to_string()).ok(),
            AppError::TooManyRequests(_) => Some(HeaderValue::from_static("60")),
            _ if status == StatusCode::TOO_MANY_REQUESTS => Some(HeaderValue::from_static("60")),
            _ if status == StatusCode::SERVICE_UNAVAILABLE => Some(HeaderValue::from_static("5")),
            _ => None,
        };
        let body = ApiErrorBody {
            code: status.as_u16(),
            message: self.client_message(),
            error_code,
        };
        let mut resp = (status, Json(body)).into_response();
        if let Some(val) = retry_after {
            resp.headers_mut().insert(header::RETRY_AFTER, val);
        }
        resp
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// JSON request body extractor that converts Axum `JsonRejection` into uniform JSON `AppError` responses.
#[derive(Debug, Clone, Copy, Default)]
pub struct AppJson<T>(pub T);

impl<S, T> FromRequest<S> for AppJson<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Json::<T>::from_request(req, state).await {
            Ok(Json(val)) => Ok(AppJson(val)),
            Err(rejection) => Err(map_json_rejection(rejection)),
        }
    }
}

fn map_json_rejection(rejection: JsonRejection) -> AppError {
    match rejection {
        JsonRejection::BytesRejection(ref b) if b.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            AppError::PayloadTooLarge("请求体大小超过限制".to_string())
        }
        JsonRejection::MissingJsonContentType(_) => {
            AppError::BadRequest("请求头 Content-Type 需为 application/json".to_string())
        }
        JsonRejection::JsonSyntaxError(err) => {
            tracing::debug!(error = %err, "JSON syntax error");
            AppError::BadRequest("请求 JSON 语法格式错误".to_string())
        }
        JsonRejection::JsonDataError(err) => {
            tracing::debug!(error = %err, "JSON data deserialization error");
            AppError::BadRequest("请求参数格式或字段类型不正确".to_string())
        }
        other => {
            let status = other.status();
            tracing::debug!(error = %other, %status, "JSON body rejection");
            if status == StatusCode::PAYLOAD_TOO_LARGE {
                AppError::PayloadTooLarge("请求体大小超过限制".to_string())
            } else {
                AppError::BadRequest("无效的请求数据".to_string())
            }
        }
    }
}

/// Query-string extractor that converts Axum `QueryRejection` into uniform JSON `AppError` responses.
#[derive(Debug, Clone, Copy, Default)]
pub struct AppQuery<T>(pub T);

impl<S, T> FromRequestParts<S> for AppQuery<T>
where
    T: DeserializeOwned + Send,
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        match Query::<T>::from_request_parts(parts, state).await {
            Ok(Query(val)) => Ok(AppQuery(val)),
            Err(QueryRejection::FailedToDeserializeQueryString(err)) => {
                tracing::debug!(error = %err, "Query parameter deserialization error");
                Err(AppError::BadRequest("查询参数格式不正确".to_string()))
            }
            Err(other) => {
                tracing::debug!(error = %other, "Query rejection");
                Err(AppError::BadRequest("查询参数格式不正确".to_string()))
            }
        }
    }
}

/// Raw body bytes extractor that converts Axum `BytesRejection` (e.g. `413 Payload Too Large`)
/// into uniform JSON `ApiErrorBody` responses.
#[derive(Debug, Clone, Default)]
pub struct AppBytes(pub Bytes);

impl<S> FromRequest<S> for AppBytes
where
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Bytes::from_request(req, state).await {
            Ok(bytes) => Ok(AppBytes(bytes)),
            Err(rejection) => Err(map_bytes_rejection(rejection)),
        }
    }
}

fn map_bytes_rejection(rejection: BytesRejection) -> AppError {
    let status = rejection.status();
    tracing::debug!(error = %rejection, %status, "Raw body bytes rejection");
    if status == StatusCode::PAYLOAD_TOO_LARGE {
        AppError::PayloadTooLarge("请求体大小超过限制".to_string())
    } else {
        AppError::BadRequest("读取请求体失败".to_string())
    }
}

/// Multipart form extractor that converts Axum `MultipartRejection` (e.g. invalid `Content-Type`
/// or missing boundary) into uniform JSON `ApiErrorBody` responses.
#[derive(Debug)]
pub struct AppMultipart(pub Multipart);

impl<S> FromRequest<S> for AppMultipart
where
    S: Send + Sync,
{
    type Rejection = AppError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        match Multipart::from_request(req, state).await {
            Ok(multipart) => Ok(AppMultipart(multipart)),
            Err(rejection) => Err(map_multipart_rejection(rejection)),
        }
    }
}

fn map_multipart_rejection(rejection: MultipartRejection) -> AppError {
    let status = rejection.status();
    tracing::debug!(error = %rejection, %status, "Multipart form rejection");
    if status == StatusCode::PAYLOAD_TOO_LARGE {
        AppError::PayloadTooLarge("上传请求体大小超过限制".to_string())
    } else {
        AppError::BadRequest("请求头 Content-Type 需为合法的 multipart/form-data".to_string())
    }
}
