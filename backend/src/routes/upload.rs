use std::{
    path::Path,
    sync::{Arc, OnceLock},
};

use axum::{
    extract::{Multipart, State},
    routing::post,
    Json, Router,
};
use chrono::Utc;
use regex::Regex;
use tokio::fs;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    middleware::auth::OptionalAuthUser,
    models::{ApiResponse, AppState, UploadResponse},
};

const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024; // 10 MB

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/upload", post(upload_image))
}

fn unsafe_svg_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(<script|javascript:|<foreignobject|\bon[a-z]+\s*=)")
            .expect("valid svg safety regex")
    })
}

fn sanitize_original_name(raw: Option<&str>) -> String {
    let name = raw.unwrap_or("upload");
    Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("upload")
        .chars()
        .take(200)
        .collect()
}

fn resolve_image_type(
    original_name: &str,
    content_type: Option<&str>,
    purpose: &str,
) -> AppResult<(&'static str, &'static str)> {
    let ext = Path::new(original_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());

    let mime = content_type
        .map(|m| m.split(';').next().unwrap_or(m).trim().to_ascii_lowercase());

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

    if resolved.0 == "svg" && purpose != "icon" {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件仅允许用于图标上传".to_string(),
        ));
    }

    Ok(resolved)
}

async fn upload_image(
    State(state): State<Arc<AppState>>,
    OptionalAuthUser(auth): OptionalAuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<ApiResponse<UploadResponse>>> {
    let mut purpose = "wallpaper".to_string();
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut original_name = "upload".to_string();
    let mut content_type: Option<String> = None;

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(format!("解析上传表单失败: {e}")))?
    {
        let field_name = field.name().unwrap_or("").to_string();
        match field_name.as_str() {
            "purpose" => {
                let val = field
                    .text()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("读取 purpose 字段失败: {e}")))?;
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    if !matches!(trimmed, "wallpaper" | "icon" | "avatar") {
                        return Err(AppError::BadRequest(
                            "purpose 仅支持 wallpaper、icon 或 avatar".to_string(),
                        ));
                    }
                    purpose = trimmed.to_string();
                }
            }
            "file" => {
                original_name = sanitize_original_name(field.file_name());
                content_type = field.content_type().map(|s| s.to_string());

                let mut buf = Vec::new();
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| AppError::BadRequest(format!("读取上传文件失败: {e}")))?
                {
                    if buf.len().saturating_add(chunk.len()) > MAX_UPLOAD_BYTES {
                        return Err(AppError::PayloadTooLarge(
                            "上传文件大小不能超过 10MB".to_string(),
                        ));
                    }
                    buf.extend_from_slice(&chunk);
                }
                file_bytes = Some(buf);
            }
            _ => {}
        }
    }

    let bytes = file_bytes.ok_or_else(|| AppError::BadRequest("缺少上传文件字段 file".to_string()))?;
    if bytes.is_empty() {
        return Err(AppError::BadRequest("上传文件不能为空".to_string()));
    }

    let (ext, mime_type) = resolve_image_type(&original_name, content_type.as_deref(), &purpose)?;

    if ext == "svg" {
        let svg_text = std::str::from_utf8(&bytes)
            .map_err(|_| AppError::UnprocessableEntity("SVG 文件必须为有效的 UTF-8 文本".to_string()))?;
        if !svg_text.to_ascii_lowercase().contains("<svg") || unsafe_svg_regex().is_match(svg_text) {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件格式无效或包含不安全脚本内容".to_string(),
            ));
        }
    }

    let id = Uuid::new_v4().to_string();
    let filename = format!("{id}.{ext}");
    let upload_dir = Path::new(&state.config.upload_dir);
    fs::create_dir_all(upload_dir)
        .await
        .map_err(|e| AppError::Internal(format!("create upload dir failed: {e}")))?;

    let target_path = upload_dir.join(&filename);
    fs::write(&target_path, &bytes)
        .await
        .map_err(|e| AppError::Internal(format!("save uploaded file failed: {e}")))?;

    let user_id = auth.map(|u| u.user_id);
    let size_bytes = bytes.len() as i64;
    let created_at = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        "#,
    )
    .bind(&id)
    .bind(&user_id)
    .bind(&purpose)
    .bind(&filename)
    .bind(&original_name)
    .bind(mime_type)
    .bind(size_bytes)
    .bind(&created_at)
    .execute(&state.db)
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
