use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use axum::{
    extract::{DefaultBodyLimit, Path as AxumPath, State},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::Utc;
use serde::Deserialize;
use tokio::{fs, io::AsyncWriteExt};
use uuid::Uuid;

use crate::{
    db,
    error::{AppError, AppMultipart, AppQuery, AppResult},
    middleware::auth::AuthUser,
    models::{
        ApiResponse, AppState, DeleteIdResponse, UploadListItem, UploadListResponse,
        UploadResponse, UploadRow,
    },
};

mod raster;
mod svg;
pub use raster::{
    parse_jpeg_dimensions_from_file, validate_ico_file_dimensions, validate_raster_dimensions,
    validate_raster_file_dimensions, MAX_RASTER_IMAGE_DIMENSION, MAX_RASTER_IMAGE_PIXELS,
    RASTER_HEADER_INSPECT_BYTES,
};
pub use svg::validate_safe_svg;

use raster::{check_raster_magic_prefix, validate_magic_bytes};

const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024; // 10 MB file size cap for raster images
pub const MAX_SVG_UPLOAD_BYTES: usize = 256 * 1024; // 256 KB file size cap for SVG icons
pub const UPLOAD_BODY_LIMIT_BYTES: usize = 12 * 1024 * 1024; // 12 MB multipart body cap
pub const MAX_UPLOAD_FILES_PER_USER: i64 = 1000;
const MAX_PURPOSE_FIELD_BYTES: usize = 64;
const UPLOAD_DELETE_RATE_LIMIT_PER_MIN: usize = 60;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/upload",
            post(upload_image).layer(DefaultBodyLimit::max(UPLOAD_BODY_LIMIT_BYTES)),
        )
        .route("/uploads", get(list_uploads))
        .route("/upload/{id}", delete(delete_upload))
        .route("/uploads/{id}", delete(delete_upload))
}

/// RAII guard for temporary or uncommitted uploaded files.
/// Automatically deletes the file on `Drop` unless `disarm()` or `persist()` has succeeded,
/// preventing leaked files on validation failure, quota rejection, panic, or client disconnect.
#[derive(Debug)]
pub struct TempUploadGuard {
    path: Option<PathBuf>,
}

impl TempUploadGuard {
    pub fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    /// Disarm automatic cleanup once the file has been durably committed.
    pub fn disarm(&mut self) -> Option<PathBuf> {
        self.path.take()
    }

    /// Move the staged file to `dest` via atomic rename (falling back to copy + remove across mount
    /// boundaries), updating the guard to track `dest` so `Drop` automatically deletes `dest` if a
    /// subsequent DB transaction fails or is cancelled. Call [`Self::disarm`] once committed.
    pub async fn move_to(&mut self, dest: &Path) -> Result<(), std::io::Error> {
        let Some(src) = self.path.clone() else {
            return Ok(());
        };
        match fs::rename(&src, dest).await {
            Ok(()) => {
                self.path = Some(dest.to_path_buf());
                Ok(())
            }
            Err(rename_err) => {
                fs::copy(&src, dest).await.map_err(|_| rename_err)?;
                self.path = Some(dest.to_path_buf());
                let _ = fs::remove_file(&src).await;
                Ok(())
            }
        }
    }

    /// Persist the staged temporary file to `dest` via atomic rename (falling back to copy + remove
    /// across mount boundaries), disarming automatic cleanup on success.
    pub async fn persist(mut self, dest: &Path) -> Result<(), std::io::Error> {
        self.move_to(dest).await?;
        self.disarm();
        Ok(())
    }
}

impl Drop for TempUploadGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let remove_fn = move || {
                if let Err(err) = std::fs::remove_file(&path) {
                    if err.kind() != std::io::ErrorKind::NotFound {
                        tracing::warn!(
                            error = %err,
                            path = %path.display(),
                            "TempUploadGuard failed to remove unpersisted upload file"
                        );
                    }
                }
            };
            if let Ok(handle) = tokio::runtime::Handle::try_current() {
                handle.spawn_blocking(remove_fn);
            } else {
                remove_fn();
            }
        }
    }
}

fn sanitize_original_name(raw: Option<&str>) -> String {
    let name = raw.unwrap_or("upload");
    let base = name
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())
        .unwrap_or("upload")
        .trim();
    let cleaned: String = base.chars().filter(|c| !c.is_control()).take(200).collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "upload".to_string()
    } else {
        cleaned
    }
}

/// Validate file extension and declared Content-Type BEFORE streaming the entire file body into memory.
fn precheck_image_extension_and_mime(
    original_name: &str,
    content_type: Option<&str>,
) -> AppResult<(&'static str, &'static str)> {
    let ext = Path::new(original_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());

    let mime = content_type.map(|m| m.split(';').next().unwrap_or(m).trim().to_ascii_lowercase());

    let resolved: (&'static str, &'static str) = match ext.as_deref() {
        Some("png") => {
            if let Some(ref m) = mime {
                if m != "image/png" && m != "application/octet-stream" {
                    return Err(AppError::UnprocessableEntity(
                        "文件 MIME 类型与 PNG 扩展名不匹配".to_string(),
                    ));
                }
            }
            ("png", "image/png")
        }
        Some("jpg") | Some("jpeg") => {
            if let Some(ref m) = mime {
                if m != "image/jpeg" && m != "image/jpg" && m != "application/octet-stream" {
                    return Err(AppError::UnprocessableEntity(
                        "文件 MIME 类型与 JPEG 扩展名不匹配".to_string(),
                    ));
                }
            }
            ("jpg", "image/jpeg")
        }
        Some("webp") => {
            if let Some(ref m) = mime {
                if m != "image/webp" && m != "application/octet-stream" {
                    return Err(AppError::UnprocessableEntity(
                        "文件 MIME 类型与 WebP 扩展名不匹配".to_string(),
                    ));
                }
            }
            ("webp", "image/webp")
        }
        Some("gif") => {
            if let Some(ref m) = mime {
                if m != "image/gif" && m != "application/octet-stream" {
                    return Err(AppError::UnprocessableEntity(
                        "文件 MIME 类型与 GIF 扩展名不匹配".to_string(),
                    ));
                }
            }
            ("gif", "image/gif")
        }
        Some("ico") => {
            if let Some(ref m) = mime {
                if !matches!(
                    m.as_str(),
                    "image/x-icon"
                        | "image/vnd.microsoft.icon"
                        | "image/ico"
                        | "application/octet-stream"
                ) {
                    return Err(AppError::UnprocessableEntity(
                        "文件 MIME 类型与 ICO 扩展名不匹配".to_string(),
                    ));
                }
            }
            ("ico", "image/x-icon")
        }
        Some("svg") => {
            if let Some(ref m) = mime {
                if m != "image/svg+xml" && m != "text/xml" && m != "application/octet-stream" {
                    return Err(AppError::UnprocessableEntity(
                        "文件 MIME 类型与 SVG 扩展名不匹配".to_string(),
                    ));
                }
            }
            ("svg", "image/svg+xml")
        }
        None => match mime.as_deref() {
            Some("image/png") => ("png", "image/png"),
            Some("image/jpeg") | Some("image/jpg") => ("jpg", "image/jpeg"),
            Some("image/webp") => ("webp", "image/webp"),
            Some("image/gif") => ("gif", "image/gif"),
            Some("image/x-icon") | Some("image/vnd.microsoft.icon") => ("ico", "image/x-icon"),
            Some("image/svg+xml") => ("svg", "image/svg+xml"),
            _ => {
                return Err(AppError::UnprocessableEntity(
                    "不支持的文件类型，仅支持 png/jpg/jpeg/webp/gif/ico/svg 图片".to_string(),
                ))
            }
        },
        Some(_) => {
            return Err(AppError::UnprocessableEntity(
                "不支持的文件类型，仅支持 png/jpg/jpeg/webp/gif/ico/svg 图片".to_string(),
            ))
        }
    };

    Ok(resolved)
}

#[derive(Debug, Default, Deserialize)]
struct UploadListQuery {
    #[serde(default)]
    limit: Option<i64>,
    #[serde(default)]
    offset: Option<i64>,
}

async fn list_uploads(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppQuery(params): AppQuery<UploadListQuery>,
) -> AppResult<Json<ApiResponse<UploadListResponse>>> {
    let limit = params
        .limit
        .unwrap_or(MAX_UPLOAD_FILES_PER_USER)
        .clamp(1, MAX_UPLOAD_FILES_PER_USER);
    let offset = params.offset.unwrap_or(0).max(0);

    let (total, used_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1",
    )
    .bind(&auth.user_id)
    .fetch_one(&state.read_db)
    .await?;

    let rows: Vec<UploadRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at
        FROM uploads
        WHERE user_id = ?1
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?2 OFFSET ?3
        "#,
    )
    .bind(&auth.user_id)
    .bind(limit)
    .bind(offset)
    .fetch_all(&state.read_db)
    .await?;

    let items: Vec<UploadListItem> = rows
        .into_iter()
        .map(|row| {
            let url = format!("/uploads/{}", row.filename);
            UploadListItem {
                id: row.id,
                url,
                filename: row.filename,
                original_name: row.original_name,
                mime_type: row.mime_type,
                size_bytes: row.size_bytes,
                purpose: row.purpose,
                created_at: row.created_at,
            }
        })
        .collect();

    let max_upload_quota_mb = state.runtime_settings.read().await.max_upload_quota_mb;
    let quota_bytes = (max_upload_quota_mb as i64).saturating_mul(1024 * 1024);

    Ok(ApiResponse::ok(UploadListResponse {
        items,
        used_bytes,
        quota_bytes,
        total,
        limit,
        offset,
        max_files: MAX_UPLOAD_FILES_PER_USER,
    }))
}

enum StagedUpload {
    /// Small SVG icon buffered in memory for full XML validation (<= 256KB)
    InMemory(Vec<u8>),
    /// Raster image streamed directly to an isolated temporary file guarded by RAII `TempUploadGuard`
    TempFile {
        guard: TempUploadGuard,
        size: usize,
        header: Vec<u8>,
    },
}

struct ParsedUploadForm {
    purpose: String,
    original_name: String,
    ext: &'static str,
    mime_type: &'static str,
    staged: StagedUpload,
}

async fn stage_svg_field(
    field: &mut axum::extract::multipart::Field<'_>,
    initial_used_bytes: i64,
    quota_bytes: i64,
    max_upload_quota_mb: u64,
) -> AppResult<StagedUpload> {
    let mut buf = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(|e| {
        let msg = e.to_string();
        tracing::debug!(error = %e, "Failed to read SVG multipart field chunk");
        if e.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE
            || msg.to_ascii_lowercase().contains("length limit")
            || msg.to_ascii_lowercase().contains("too large")
        {
            AppError::PayloadTooLarge("SVG 图标文件大小不能超过 256KB".to_string())
        } else {
            AppError::BadRequest("读取上传文件失败，请检查表单格式后重试".to_string())
        }
    })? {
        if buf.len().saturating_add(chunk.len()) > MAX_SVG_UPLOAD_BYTES {
            return Err(AppError::PayloadTooLarge(
                "SVG 图标文件大小不能超过 256KB".to_string(),
            ));
        }
        if initial_used_bytes.saturating_add(buf.len().saturating_add(chunk.len()) as i64)
            > quota_bytes
        {
            return Err(AppError::quota_exceeded(format!(
                "上传存储配额已满（上限 {max_upload_quota_mb}MB），请删除旧上传文件后再试"
            )));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(StagedUpload::InMemory(buf))
}

async fn stage_raster_field(
    field: &mut axum::extract::multipart::Field<'_>,
    ext: &'static str,
    temp_dir: &Path,
    initial_used_bytes: i64,
    quota_bytes: i64,
    max_upload_quota_mb: u64,
) -> AppResult<StagedUpload> {
    // Fail-fast: validate raster magic bytes on the first chunk (<= 16 bytes)
    // BEFORE creating or writing any temp file to disk.
    let tmp_path = temp_dir.join(format!(".tmp-{}.{}", Uuid::new_v4(), ext));
    // Declare RAII guard BEFORE opening file handle so on early return/cancel/drop
    // the file handle closes first (required on Windows) and the guard unlinks the file.
    let tmp_guard = TempUploadGuard::new(tmp_path.clone());

    let mut total_size = 0usize;
    let mut header = Vec::with_capacity(1024);
    let mut pending_prefix = Vec::with_capacity(16);
    let mut magic_validated = false;
    {
        let mut tmp_file: Option<fs::File> = None;

        while let Some(chunk) = field.chunk().await.map_err(|e| {
            let msg = e.to_string();
            tracing::debug!(error = %e, "Failed to read raster multipart field chunk");
            if e.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE
                || msg.to_ascii_lowercase().contains("length limit")
                || msg.to_ascii_lowercase().contains("too large")
            {
                AppError::PayloadTooLarge("上传文件大小不能超过 10MB".to_string())
            } else {
                AppError::BadRequest("读取上传文件失败，请检查表单格式后重试".to_string())
            }
        })? {
            let next_size = total_size.saturating_add(chunk.len());
            if next_size > MAX_UPLOAD_BYTES {
                return Err(AppError::PayloadTooLarge(
                    "上传文件大小不能超过 10MB".to_string(),
                ));
            }
            if initial_used_bytes.saturating_add(next_size as i64) > quota_bytes {
                return Err(AppError::quota_exceeded(format!(
                    "上传存储配额已满（上限 {max_upload_quota_mb}MB），请删除旧上传文件后再试"
                )));
            }
            if header.len() < RASTER_HEADER_INSPECT_BYTES {
                let take = (RASTER_HEADER_INSPECT_BYTES - header.len()).min(chunk.len());
                header.extend_from_slice(&chunk[..take]);
            }
            if !magic_validated {
                pending_prefix.extend_from_slice(&chunk);
                if check_raster_magic_prefix(ext, &pending_prefix)? {
                    magic_validated = true;
                    fs::create_dir_all(temp_dir).await.map_err(|e| {
                        AppError::Internal(format!("create temp upload dir failed: {e}"))
                    })?;
                    let mut file = fs::File::create(&tmp_path).await.map_err(|e| {
                        AppError::Internal(format!("create temp upload file failed: {e}"))
                    })?;
                    file.write_all(&pending_prefix).await.map_err(|e| {
                        AppError::Internal(format!("write temp upload file failed: {e}"))
                    })?;
                    pending_prefix.clear();
                    tmp_file = Some(file);
                } else if pending_prefix.len() >= 16 {
                    validate_magic_bytes(ext, &pending_prefix)?;
                }
            } else if let Some(ref mut file) = tmp_file {
                file.write_all(&chunk).await.map_err(|e| {
                    AppError::Internal(format!("write temp upload file failed: {e}"))
                })?;
            }
            total_size = next_size;
        }

        if let Some(ref mut file) = tmp_file {
            file.flush()
                .await
                .map_err(|e| AppError::Internal(format!("flush temp upload file failed: {e}")))?;
        } else if !pending_prefix.is_empty() {
            validate_magic_bytes(ext, &pending_prefix)?;
            fs::create_dir_all(temp_dir)
                .await
                .map_err(|e| AppError::Internal(format!("create temp upload dir failed: {e}")))?;
            let mut file = fs::File::create(&tmp_path)
                .await
                .map_err(|e| AppError::Internal(format!("create temp upload file failed: {e}")))?;
            file.write_all(&pending_prefix)
                .await
                .map_err(|e| AppError::Internal(format!("write temp upload file failed: {e}")))?;
            file.flush()
                .await
                .map_err(|e| AppError::Internal(format!("flush temp upload file failed: {e}")))?;
        }
    }

    Ok(StagedUpload::TempFile {
        guard: tmp_guard,
        size: total_size,
        header,
    })
}

async fn parse_upload_multipart(
    mut multipart: axum::extract::Multipart,
    temp_dir: &Path,
    initial_used_bytes: i64,
    quota_bytes: i64,
    max_upload_quota_mb: u64,
) -> AppResult<ParsedUploadForm> {
    let mut explicit_purpose: Option<String> = None;
    let mut staged: Option<StagedUpload> = None;
    let mut original_name = "upload".to_string();
    let mut resolved_type: Option<(&'static str, &'static str)> = None;

    while let Some(mut field) = multipart.next_field().await.map_err(|e| {
        tracing::debug!(error = %e, "Failed to read next multipart form field");
        if e.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE {
            AppError::PayloadTooLarge("上传请求体大小超过限制".to_string())
        } else {
            AppError::BadRequest("解析上传表单失败，请检查请求格式".to_string())
        }
    })? {
        let field_name = field.name().unwrap_or("").to_string();
        match field_name.as_str() {
            "purpose" => {
                let mut purpose_bytes = Vec::with_capacity(MAX_PURPOSE_FIELD_BYTES);
                while let Some(chunk) = field.chunk().await.map_err(|e| {
                    tracing::debug!(error = %e, "Failed to read purpose multipart field chunk");
                    AppError::BadRequest("读取 purpose 字段失败，请检查请求格式".to_string())
                })? {
                    if purpose_bytes.len().saturating_add(chunk.len()) > MAX_PURPOSE_FIELD_BYTES {
                        return Err(AppError::BadRequest(format!(
                            "purpose 字段长度不能超过 {MAX_PURPOSE_FIELD_BYTES} 字节"
                        )));
                    }
                    purpose_bytes.extend_from_slice(&chunk);
                }
                let val = String::from_utf8(purpose_bytes).map_err(|_| {
                    AppError::BadRequest("purpose 字段必须为有效的 UTF-8 文本".to_string())
                })?;
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    if !matches!(trimmed, "wallpaper" | "icon" | "avatar") {
                        return Err(AppError::BadRequest(
                            "purpose 仅支持 wallpaper、icon 或 avatar".to_string(),
                        ));
                    }
                    if resolved_type.is_some_and(|(ext, _)| ext == "svg") && trimmed != "icon" {
                        return Err(AppError::UnprocessableEntity(
                            "SVG 文件仅允许用于图标上传".to_string(),
                        ));
                    }
                    explicit_purpose = Some(trimmed.to_string());
                }
            }
            "file" => {
                if staged.is_some() {
                    return Err(AppError::BadRequest(
                        "单次请求仅允许上传一个文件".to_string(),
                    ));
                }
                original_name = sanitize_original_name(field.file_name());
                let content_type = field.content_type().map(|s| s.to_string());

                // Pre-check extension & MIME BEFORE reading the file stream
                let img_type =
                    precheck_image_extension_and_mime(&original_name, content_type.as_deref())?;

                if img_type.0 == "svg" && explicit_purpose.as_deref().is_some_and(|p| p != "icon") {
                    return Err(AppError::UnprocessableEntity(
                        "SVG 文件仅允许用于图标上传".to_string(),
                    ));
                }

                resolved_type = Some(img_type);
                let next_staged = if img_type.0 == "svg" {
                    stage_svg_field(
                        &mut field,
                        initial_used_bytes,
                        quota_bytes,
                        max_upload_quota_mb,
                    )
                    .await?
                } else {
                    stage_raster_field(
                        &mut field,
                        img_type.0,
                        temp_dir,
                        initial_used_bytes,
                        quota_bytes,
                        max_upload_quota_mb,
                    )
                    .await?
                };
                staged = Some(next_staged);
            }
            _ => {}
        }
    }

    let purpose = explicit_purpose.unwrap_or_else(|| "wallpaper".to_string());
    let Some(staged_upload) = staged else {
        return Err(AppError::BadRequest("缺少上传文件字段 file".to_string()));
    };
    let Some((ext, mime_type)) = resolved_type else {
        return Err(AppError::UnprocessableEntity(
            "无法识别上传文件的图片类型".to_string(),
        ));
    };

    Ok(ParsedUploadForm {
        purpose,
        original_name,
        ext,
        mime_type,
        staged: staged_upload,
    })
}

async fn stage_upload_to_guarded_target(
    staged_upload: StagedUpload,
    temp_dir: &Path,
    file_path: &Path,
    ext: &str,
) -> AppResult<TempUploadGuard> {
    match staged_upload {
        StagedUpload::InMemory(bytes) => {
            fs::create_dir_all(temp_dir)
                .await
                .map_err(|e| AppError::Internal(format!("create temp upload dir failed: {e}")))?;
            let tmp_path = temp_dir.join(format!(".tmp-{}.{ext}", Uuid::new_v4()));
            let mut tmp_guard = TempUploadGuard::new(tmp_path.clone());
            {
                let mut file = fs::File::create(&tmp_path).await.map_err(|e| {
                    AppError::Internal(format!("create staged svg file failed: {e}"))
                })?;
                file.write_all(&bytes).await.map_err(|e| {
                    AppError::Internal(format!("write staged svg file failed: {e}"))
                })?;
                file.flush().await.map_err(|e| {
                    AppError::Internal(format!("flush staged svg file failed: {e}"))
                })?;
            }
            tmp_guard
                .move_to(file_path)
                .await
                .map_err(|e| AppError::Internal(format!("finalize uploaded svg failed: {e}")))?;
            Ok(tmp_guard)
        }
        StagedUpload::TempFile { mut guard, .. } => {
            guard
                .move_to(file_path)
                .await
                .map_err(|e| AppError::Internal(format!("finalize uploaded file failed: {e}")))?;
            Ok(guard)
        }
    }
}

/// Two-phase race-free upload commit:
/// Phase 1: atomically rename staged file to `upload_dir/{id}.{ext}` OUTSIDE SQLite lock while keeping
///          an active `TempUploadGuard` pointing to `file_path` (auto-deletes on any DB error, quota
///          rejection, or client disconnect). Because the UUID row is not in DB yet, concurrent list
///          or delete requests can never observe a 404 window or race-create a ghost file.
/// Phase 2: short `BEGIN IMMEDIATE` transaction validates byte quota + 1,000 file limit and inserts the
///          DB row; only after `tx.commit()` succeeds is `file_guard.disarm()` called.
#[allow(clippy::too_many_arguments)]
async fn commit_upload_two_phase(
    state: &AppState,
    user_id: &str,
    id: &str,
    purpose: &str,
    filename: &str,
    original_name: &str,
    mime_type: &str,
    ext: &str,
    size_bytes: i64,
    quota_bytes: i64,
    staged_upload: StagedUpload,
    temp_dir: &Path,
    file_path: &Path,
) -> AppResult<()> {
    // Phase 1: atomic disk placement outside SQLite write lock, guarded by `TempUploadGuard`
    let mut file_guard =
        stage_upload_to_guarded_target(staged_upload, temp_dir, file_path, ext).await?;

    let created_at = db::format_utc_rfc3339(Utc::now());

    // Phase 2: short exclusive write transaction for TOCTOU-safe quota & file-count check + metadata insert
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let (file_count, used_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1",
    )
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;

    if file_count >= MAX_UPLOAD_FILES_PER_USER {
        let _ = tx.rollback().await;
        return Err(AppError::quota_exceeded(format!(
            "上传文件数量已达上限（最多 {MAX_UPLOAD_FILES_PER_USER} 个），请删除旧上传文件后再试"
        )));
    }

    if used_bytes.saturating_add(size_bytes) > quota_bytes {
        let _ = tx.rollback().await;
        let max_mb = (quota_bytes / (1024 * 1024)).max(1);
        return Err(AppError::quota_exceeded(format!(
            "上传存储配额已满（上限 {max_mb}MB），请删除旧上传文件后再试"
        )));
    }

    sqlx::query(
        r#"
        INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        "#,
    )
    .bind(id)
    .bind(user_id)
    .bind(purpose)
    .bind(filename)
    .bind(original_name)
    .bind(mime_type)
    .bind(size_bytes)
    .bind(&created_at)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    file_guard.disarm();

    Ok(())
}

async fn upload_image(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AppMultipart(multipart): AppMultipart,
) -> AppResult<Json<ApiResponse<UploadResponse>>> {
    // 1. Per-user sliding-window upload rate limit (e.g. 20 req/min)
    if !state.upload_rate_limiter.check_and_record(
        &format!("upload:user:{}", auth.user_id),
        Duration::from_secs(60),
        state.config.upload_rate_limit_per_min,
    ) {
        tracing::warn!(
            event = "upload.rate_limited",
            user_id = %auth.user_id,
            username = %auth.username,
            limit_per_min = state.config.upload_rate_limit_per_min,
            "Upload rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "上传请求过于频繁，请稍后再试".to_string(),
        ));
    }

    // 1b. Per-user concurrent in-flight upload cap (prevents 20x concurrent temp-disk amplification)
    let Some(_concurrency_guard) = state.try_acquire_user_upload_slot(&auth.user_id) else {
        tracing::warn!(
            event = "upload.concurrency_limited",
            user_id = %auth.user_id,
            username = %auth.username,
            "Concurrent per-user upload limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "当前并发上传任务过多，请等待部分文件完成后再试".to_string(),
        ));
    };

    // 2. Fast quota & file-count precheck on read_db BEFORE reading multipart body or creating any temp file
    let max_upload_quota_mb = state.runtime_settings.read().await.max_upload_quota_mb;
    let quota_bytes = (max_upload_quota_mb as i64).saturating_mul(1024 * 1024);
    let (initial_file_count, initial_used_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1",
    )
    .bind(&auth.user_id)
    .fetch_one(&state.read_db)
    .await?;

    if initial_file_count >= MAX_UPLOAD_FILES_PER_USER {
        return Err(AppError::quota_exceeded(format!(
            "上传文件数量已达上限（最多 {MAX_UPLOAD_FILES_PER_USER} 个），请删除旧上传文件后再试"
        )));
    }

    if initial_used_bytes >= quota_bytes {
        return Err(AppError::quota_exceeded(format!(
            "上传存储配额已满（上限 {max_upload_quota_mb}MB），请删除旧上传文件后再试"
        )));
    }

    let upload_dir = Path::new(&state.config.upload_dir);
    let temp_dir = db::upload_temp_dir(upload_dir);

    let parsed = parse_upload_multipart(
        multipart,
        &temp_dir,
        initial_used_bytes,
        quota_bytes,
        max_upload_quota_mb,
    )
    .await?;

    let ParsedUploadForm {
        purpose,
        original_name,
        ext,
        mime_type,
        staged: staged_upload,
    } = parsed;

    let file_len = match &staged_upload {
        StagedUpload::InMemory(b) => b.len(),
        StagedUpload::TempFile { size, .. } => *size,
    };
    if file_len == 0 {
        return Err(AppError::BadRequest("上传文件不能为空".to_string()));
    }

    if ext == "svg" {
        if purpose != "icon" {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件仅允许用于图标上传".to_string(),
            ));
        }
        if file_len > MAX_SVG_UPLOAD_BYTES {
            return Err(AppError::PayloadTooLarge(
                "SVG 图标文件大小不能超过 256KB".to_string(),
            ));
        }
    }

    match &staged_upload {
        StagedUpload::InMemory(bytes) => validate_magic_bytes(ext, bytes)?,
        StagedUpload::TempFile { guard, header, .. } => {
            validate_magic_bytes(ext, header)?;
            let staged_path = guard.path().ok_or_else(|| {
                AppError::Internal("staged raster upload path missing".to_string())
            })?;
            validate_raster_file_dimensions(ext, staged_path, header).await?;
        }
    }

    let size_bytes = file_len as i64;

    // Fresh pre-check before touching final path so clearly over-quota requests fail fast
    let (precheck_file_count, precheck_used_bytes): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1",
    )
    .bind(&auth.user_id)
    .fetch_one(&state.read_db)
    .await?;

    if precheck_file_count >= MAX_UPLOAD_FILES_PER_USER {
        return Err(AppError::quota_exceeded(format!(
            "上传文件数量已达上限（最多 {MAX_UPLOAD_FILES_PER_USER} 个），请删除旧上传文件后再试"
        )));
    }

    if precheck_used_bytes.saturating_add(size_bytes) > quota_bytes {
        return Err(AppError::quota_exceeded(format!(
            "上传存储配额已满（上限 {max_upload_quota_mb}MB），请删除旧上传文件后再试"
        )));
    }

    let id = Uuid::new_v4().to_string();
    let filename = format!("{id}.{ext}");
    fs::create_dir_all(upload_dir)
        .await
        .map_err(|e| AppError::Internal(format!("create upload dir failed: {e}")))?;

    let file_path = upload_dir.join(&filename);
    commit_upload_two_phase(
        &state,
        &auth.user_id,
        &id,
        &purpose,
        &filename,
        &original_name,
        mime_type,
        ext,
        size_bytes,
        quota_bytes,
        staged_upload,
        &temp_dir,
        &file_path,
    )
    .await?;

    Ok(ApiResponse::ok(UploadResponse {
        id,
        url: format!("/uploads/{filename}"),
        filename,
        original_name,
        mime_type: mime_type.to_string(),
        size_bytes,
        purpose,
    }))
}

async fn delete_upload(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    AxumPath(raw_id): AxumPath<String>,
) -> AppResult<Json<ApiResponse<DeleteIdResponse>>> {
    if !state.write_rate_limiter.check_and_record(
        &format!("upload_delete:user:{}", auth.user_id),
        Duration::from_secs(60),
        UPLOAD_DELETE_RATE_LIMIT_PER_MIN,
    ) {
        tracing::warn!(
            event = "upload.delete.rate_limited",
            user_id = %auth.user_id,
            "Upload delete rate limit exceeded (429)"
        );
        return Err(AppError::TooManyRequests(
            "删除操作过于频繁，请稍后再试".to_string(),
        ));
    }

    let target = raw_id.trim();
    if target.is_empty() {
        return Err(AppError::NotFound("上传文件不存在".to_string()));
    }

    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT id, filename FROM uploads WHERE (id = ?1 OR filename = ?1) AND user_id = ?2 LIMIT 1",
    )
    .bind(target)
    .bind(&auth.user_id)
    .fetch_optional(&state.read_db)
    .await?;

    let Some((id, filename)) = row else {
        return Err(AppError::NotFound("上传文件不存在".to_string()));
    };

    // Detach record first (`user_id = NULL`) so it immediately leaves the user's quota & list.
    // Only DELETE the DB row once physical file deletion succeeds or reports `NotFound`;
    // otherwise keep `user_id = NULL` so periodic `cleanup_orphan_uploads` retries cleanly.
    let detach_res =
        sqlx::query("UPDATE uploads SET user_id = NULL WHERE id = ?1 AND user_id = ?2")
            .bind(&id)
            .bind(&auth.user_id)
            .execute(&state.db)
            .await?;

    if detach_res.rows_affected() == 0 {
        return Err(AppError::NotFound("上传文件不存在".to_string()));
    }

    let mut physically_removed = true;
    if let Some(safe_name) = Path::new(&filename).file_name() {
        let file_path = Path::new(&state.config.upload_dir).join(safe_name);
        if let Err(err) = fs::remove_file(&file_path).await {
            if err.kind() != std::io::ErrorKind::NotFound {
                physically_removed = false;
                tracing::warn!(
                    error = %err,
                    upload_id = %id,
                    user_id = %auth.user_id,
                    path = %file_path.display(),
                    "Failed to delete physical uploaded file during delete_upload; keeping detached row for orphan cleanup"
                );
            }
        }
    }

    if physically_removed {
        let _ = sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id IS NULL")
            .bind(&id)
            .execute(&state.db)
            .await;
    }

    Ok(ApiResponse::ok(DeleteIdResponse { deleted: true, id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_temp_upload_guard_cleans_up_on_drop_and_preserves_on_persist() {
        let base_dir =
            std::env::temp_dir().join(format!("webdesk-temp-guard-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&base_dir).unwrap();

        // 1. Dropping an unpersisted TempUploadGuard deletes the file automatically
        let leaked_path = base_dir.join(".tmp-leaked.png");
        std::fs::write(&leaked_path, b"partial-bytes").unwrap();
        assert!(leaked_path.exists());
        {
            let _guard = TempUploadGuard::new(leaked_path.clone());
            assert_eq!(_guard.path(), Some(leaked_path.as_path()));
        }
        // Drop offloads removal onto `spawn_blocking` inside a Tokio runtime; wait briefly.
        for _ in 0..50 {
            if !leaked_path.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(
            !leaked_path.exists(),
            "TempUploadGuard must unlink unpersisted file on drop"
        );

        // 2. Persisting moves the file to dest and disarms drop cleanup
        let staged_path = base_dir.join(".tmp-ok.png");
        let dest_path = base_dir.join("final.png");
        std::fs::write(&staged_path, b"good-bytes").unwrap();
        let guard = TempUploadGuard::new(staged_path.clone());
        guard.persist(&dest_path).await.expect("persist temp file");
        assert!(!staged_path.exists());
        assert!(dest_path.exists());
        assert_eq!(std::fs::read(&dest_path).unwrap(), b"good-bytes");

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn test_sanitize_original_name_strips_unix_and_windows_separators() {
        assert_eq!(
            sanitize_original_name(Some(r"C:\Users\alice\Pictures\wall.png")),
            "wall.png"
        );
        assert_eq!(
            sanitize_original_name(Some("/var/tmp/sub/avatar.webp")),
            "avatar.webp"
        );
        assert_eq!(
            sanitize_original_name(Some(r"..\..\secret\icon.svg")),
            "icon.svg"
        );
        assert_eq!(sanitize_original_name(Some("..")), "upload");
        assert_eq!(sanitize_original_name(Some("   ")), "upload");
        assert_eq!(sanitize_original_name(None), "upload");
    }
}
