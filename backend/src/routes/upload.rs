use std::{
    path::Path,
    sync::{Arc, OnceLock},
};

use axum::{
    extract::{DefaultBodyLimit, Multipart, State},
    routing::post,
    Json, Router,
};
use chrono::Utc;
use regex::Regex;
use tokio::fs;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    middleware::auth::AuthUser,
    models::{ApiResponse, AppState, UploadResponse},
};

const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024; // 10 MB file size cap
pub const UPLOAD_BODY_LIMIT_BYTES: usize = 12 * 1024 * 1024; // 12 MB multipart body cap

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route(
        "/upload",
        post(upload_image).layer(DefaultBodyLimit::max(UPLOAD_BODY_LIMIT_BYTES)),
    )
}

fn unsafe_svg_tag_or_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)(<!doctype\b|<!entity\b|<!\[cdata\[|<\s*/?\s*(?:script|foreignobject|iframe|object|embed|applet|meta|base|link|animate|animatemotion|animatetransform|set|handler|listener|audio|video|portal|frame|frameset|form|input|button|textarea)\b|[\s/"']on[a-z0-9_]+\s*=|(?:href|xlink:href|src)\s*=\s*["']?\s*(?:javascript:|vbscript:|data:|https?:|//)|@import\b|expression\s*\()"#,
        )
        .expect("valid svg safety regex")
    })
}

fn xml_numeric_entity_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));?")
            .expect("valid xml numeric entity regex")
    })
}

fn decode_xml_entities_for_scan(input: &str) -> String {
    let decoded_numeric = xml_numeric_entity_regex().replace_all(input, |caps: &regex::Captures| {
        let code = if let Some(hex) = caps.get(1) {
            u32::from_str_radix(hex.as_str(), 16).ok()
        } else if let Some(dec) = caps.get(2) {
            dec.as_str().parse::<u32>().ok()
        } else {
            None
        };
        code.and_then(char::from_u32)
            .map(|c| c.to_string())
            .unwrap_or_else(|| " ".to_string())
    });

    decoded_numeric
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&colon;", ":")
        .replace("&tab;", "\t")
        .replace("&newline;", "\n")
        .replace("&amp;", "&")
}

fn validate_safe_svg(bytes: &[u8]) -> AppResult<()> {
    if bytes.contains(&0) {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件包含非法空字节".to_string(),
        ));
    }

    let raw_svg = std::str::from_utf8(bytes).map_err(|_| {
        AppError::UnprocessableEntity("SVG 文件必须为有效的 UTF-8 文本".to_string())
    })?;

    let trimmed = raw_svg.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err(AppError::UnprocessableEntity("SVG 文件内容为空".to_string()));
    }

    let lower = trimmed.to_ascii_lowercase();
    if !lower.contains("<svg") || (!lower.contains("</svg>") && !lower.ends_with("/>")) {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件缺少合法的 <svg> 根节点结构".to_string(),
        ));
    }

    // Check raw content first
    if unsafe_svg_tag_or_attr_regex().is_match(trimmed) {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件包含不允许的标签、外部引用或脚本属性".to_string(),
        ));
    }

    // Decode numeric/named XML entities ( up to 2 passes to catch nested `&amp;#x6a;` )
    let pass1 = decode_xml_entities_for_scan(trimmed);
    let pass2 = decode_xml_entities_for_scan(&pass1);
    for candidate in [&pass1, &pass2] {
        if unsafe_svg_tag_or_attr_regex().is_match(candidate) {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件包含编码混淆的不安全脚本或危险属性".to_string(),
            ));
        }

        // Strip control characters and whitespace to catch `j a v a s c r i p t :`
        let compact: String = candidate
            .chars()
            .filter(|c| !c.is_control() && !c.is_whitespace())
            .collect::<String>()
            .to_ascii_lowercase();

        if compact.contains("javascript:")
            || compact.contains("vbscript:")
            || compact.contains("data:text/")
            || compact.contains("data:image/svg")
        {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件包含不安全的协议内容".to_string(),
            ));
        }
    }

    Ok(())
}

fn validate_magic_bytes(ext: &str, bytes: &[u8]) -> AppResult<()> {
    let valid = match ext {
        "png" => bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "jpg" => bytes.len() >= 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "ico" => {
            (bytes.len() >= 4 && &bytes[0..4] == &[0x00, 0x00, 0x01, 0x00])
                || bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
        }
        "svg" => {
            validate_safe_svg(bytes)?;
            true
        }
        _ => false,
    };

    if !valid {
        return Err(AppError::UnprocessableEntity(
            "文件二进制头（Magic Bytes）与所声明的图片格式不匹配".to_string(),
        ));
    }

    Ok(())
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

/// Validate file extension and declared Content-Type BEFORE streaming the entire file body into memory.
fn precheck_image_extension_and_mime(
    original_name: &str,
    content_type: Option<&str>,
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

    Ok(resolved)
}

async fn upload_image(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<ApiResponse<UploadResponse>>> {
    let mut purpose = "wallpaper".to_string();
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut original_name = "upload".to_string();
    let mut resolved_type: Option<(&'static str, &'static str)> = None;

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
                let content_type = field.content_type().map(|s| s.to_string());

                // Pre-check extension & MIME BEFORE reading the file stream into memory
                let img_type =
                    precheck_image_extension_and_mime(&original_name, content_type.as_deref())?;
                resolved_type = Some(img_type);

                let mut buf = Vec::new();
                while let Some(chunk) = field
                    .chunk()
                    .await
                    .map_err(|e| {
                        let msg = e.to_string();
                        if msg.to_ascii_lowercase().contains("length limit")
                            || msg.to_ascii_lowercase().contains("too large")
                        {
                            AppError::PayloadTooLarge("上传文件大小不能超过 10MB".to_string())
                        } else {
                            AppError::BadRequest(format!("读取上传文件失败: {e}"))
                        }
                    })?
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

    let bytes =
        file_bytes.ok_or_else(|| AppError::BadRequest("缺少上传文件字段 file".to_string()))?;
    if bytes.is_empty() {
        return Err(AppError::BadRequest("上传文件不能为空".to_string()));
    }

    let (ext, mime_type) = resolved_type.ok_or_else(|| {
        AppError::UnprocessableEntity("无法识别上传文件的图片类型".to_string())
    })?;

    if ext == "svg" && purpose != "icon" {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件仅允许用于图标上传".to_string(),
        ));
    }

    validate_magic_bytes(ext, &bytes)?;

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

    let size_bytes = bytes.len() as i64;
    let created_at = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO uploads (id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        "#,
    )
    .bind(&id)
    .bind(&auth.user_id)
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
