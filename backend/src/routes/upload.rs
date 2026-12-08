use std::{
    path::Path,
    sync::{Arc, OnceLock},
};

use axum::{
    extract::{DefaultBodyLimit, Multipart, Path as AxumPath, State},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::Utc;
use regex::Regex;
use tokio::fs;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    middleware::auth::AuthUser,
    models::{
        ApiResponse, AppState, DeleteIdResponse, UploadListItem, UploadListResponse,
        UploadResponse, UploadRow,
    },
};

const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024; // 10 MB file size cap for raster images
const MAX_SVG_UPLOAD_BYTES: usize = 256 * 1024; // 256 KB file size cap for SVG icons
pub const UPLOAD_BODY_LIMIT_BYTES: usize = 12 * 1024 * 1024; // 12 MB multipart body cap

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

fn unsafe_svg_tag_or_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)(<!doctype\b|<!entity\b|<!\[cdata\[|<\?\s*xml-stylesheet\b|<\s*/?\s*(?:[a-z0-9_.-]+\s*:\s*)?(?:script|foreignobject|iframe|object|embed|applet|meta|base|link|animate|animatemotion|animatetransform|animatecolor|set|handler|listener|audio|video|portal|frame|frameset|form|input|button|textarea|isindex|discard)\b|[\s/"'](?:[a-z0-9_.-]+\s*:\s*)?on[a-z0-9_.-]+\s*=|@import\b|expression\s*\(|url\s*\(\s*["']?\s*(?:javascript:|vbscript:|data:|https?:|//)|http://www\.w3\.org/1999/xhtml|http://www\.w3\.org/1999/xsl/transform|http://www\.w3\.org/2001/xml-events|http://www\.w3\.org/2001/xinclude)"#,
        )
        .expect("valid svg safety regex")
    })
}

fn svg_href_or_src_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)[\s/"'](?:[a-z0-9_.-]+\s*:\s*)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))"#,
        )
        .expect("valid svg href/src attribute regex")
    })
}

fn svg_root_open_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)<\s*(?:[a-z0-9_.-]+\s*:\s*)?svg\b").expect("valid svg root open regex")
    })
}

fn svg_root_close_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)</\s*(?:[a-z0-9_.-]+\s*:\s*)?svg\s*>")
            .expect("valid svg root close regex")
    })
}

fn has_unsafe_svg_href_or_src(svg_text: &str) -> bool {
    for caps in svg_href_or_src_attr_regex().captures_iter(svg_text) {
        let raw_val = caps
            .get(1)
            .or_else(|| caps.get(2))
            .or_else(|| caps.get(3))
            .map(|m| m.as_str())
            .unwrap_or("");
        let cleaned: String = raw_val
            .chars()
            .filter(|c| !c.is_control() && !c.is_whitespace())
            .collect();
        // Standalone SVG icons may only use internal `#id` fragment references on `href`/`xlink:href`/`src`
        if !cleaned.starts_with('#') || cleaned.len() < 2 {
            return true;
        }
    }
    false
}

fn xml_numeric_entity_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));?")
            .expect("valid xml numeric entity regex")
    })
}

fn decode_xml_entities_for_scan(input: &str) -> String {
    let decoded_numeric =
        xml_numeric_entity_regex().replace_all(input, |caps: &regex::Captures| {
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
        return Err(AppError::UnprocessableEntity(
            "SVG 文件内容为空".to_string(),
        ));
    }

    if !svg_root_open_regex().is_match(trimmed)
        || (!svg_root_close_regex().is_match(trimmed) && !trimmed.ends_with("/>"))
    {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件缺少合法的 <svg> 根节点结构".to_string(),
        ));
    }

    // Check raw content first (including XML-namespaced dangerous tags/attributes & external href/src)
    if unsafe_svg_tag_or_attr_regex().is_match(trimmed) || has_unsafe_svg_href_or_src(trimmed) {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件包含不允许的标签、外部引用或脚本属性".to_string(),
        ));
    }

    // Decode numeric/named XML entities (up to 2 passes to catch nested `&amp;#x6a;`)
    let pass1 = decode_xml_entities_for_scan(trimmed);
    let pass2 = decode_xml_entities_for_scan(&pass1);
    for candidate in [&pass1, &pass2] {
        if unsafe_svg_tag_or_attr_regex().is_match(candidate)
            || has_unsafe_svg_href_or_src(candidate)
        {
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
            bytes.starts_with(&[0x00, 0x00, 0x01, 0x00])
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

async fn list_uploads(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> AppResult<Json<ApiResponse<UploadListResponse>>> {
    let rows: Vec<UploadRow> = sqlx::query_as(
        r#"
        SELECT id, user_id, purpose, filename, original_name, mime_type, size_bytes, created_at
        FROM uploads
        WHERE user_id = ?1
        ORDER BY created_at DESC, rowid DESC
        "#,
    )
    .bind(&auth.user_id)
    .fetch_all(&state.db)
    .await?;

    let mut used_bytes: i64 = 0;
    let items: Vec<UploadListItem> = rows
        .into_iter()
        .map(|row| {
            used_bytes = used_bytes.saturating_add(row.size_bytes);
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

    let quota_bytes = (state.config.max_upload_quota_mb as i64).saturating_mul(1024 * 1024);

    Ok(ApiResponse::ok(UploadListResponse {
        items,
        used_bytes,
        quota_bytes,
    }))
}

async fn upload_image(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<ApiResponse<UploadResponse>>> {
    let mut explicit_purpose: Option<String> = None;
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
                    if resolved_type.is_some_and(|(ext, _)| ext == "svg") && trimmed != "icon" {
                        return Err(AppError::UnprocessableEntity(
                            "SVG 文件仅允许用于图标上传".to_string(),
                        ));
                    }
                    explicit_purpose = Some(trimmed.to_string());
                }
            }
            "file" => {
                if file_bytes.is_some() {
                    return Err(AppError::BadRequest(
                        "单次请求仅允许上传一个文件".to_string(),
                    ));
                }
                original_name = sanitize_original_name(field.file_name());
                let content_type = field.content_type().map(|s| s.to_string());

                // Pre-check extension & MIME BEFORE reading the file stream into memory
                let img_type =
                    precheck_image_extension_and_mime(&original_name, content_type.as_deref())?;

                if img_type.0 == "svg" && explicit_purpose.as_deref().is_some_and(|p| p != "icon") {
                    return Err(AppError::UnprocessableEntity(
                        "SVG 文件仅允许用于图标上传".to_string(),
                    ));
                }

                resolved_type = Some(img_type);
                let max_bytes = if img_type.0 == "svg" {
                    MAX_SVG_UPLOAD_BYTES
                } else {
                    MAX_UPLOAD_BYTES
                };

                let mut buf = Vec::new();
                while let Some(chunk) = field.chunk().await.map_err(|e| {
                    let msg = e.to_string();
                    if msg.to_ascii_lowercase().contains("length limit")
                        || msg.to_ascii_lowercase().contains("too large")
                    {
                        AppError::PayloadTooLarge("上传文件大小不能超过 10MB".to_string())
                    } else {
                        AppError::BadRequest(format!("读取上传文件失败: {e}"))
                    }
                })? {
                    if buf.len().saturating_add(chunk.len()) > max_bytes {
                        if img_type.0 == "svg" {
                            return Err(AppError::PayloadTooLarge(
                                "SVG 图标文件大小不能超过 256KB".to_string(),
                            ));
                        }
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

    let purpose = explicit_purpose.unwrap_or_else(|| "wallpaper".to_string());
    let bytes =
        file_bytes.ok_or_else(|| AppError::BadRequest("缺少上传文件字段 file".to_string()))?;
    if bytes.is_empty() {
        return Err(AppError::BadRequest("上传文件不能为空".to_string()));
    }

    let (ext, mime_type) = resolved_type
        .ok_or_else(|| AppError::UnprocessableEntity("无法识别上传文件的图片类型".to_string()))?;

    if ext == "svg" {
        if purpose != "icon" {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件仅允许用于图标上传".to_string(),
            ));
        }
        if bytes.len() > MAX_SVG_UPLOAD_BYTES {
            return Err(AppError::PayloadTooLarge(
                "SVG 图标文件大小不能超过 256KB".to_string(),
            ));
        }
    }

    validate_magic_bytes(ext, &bytes)?;

    let size_bytes = bytes.len() as i64;
    let quota_bytes = (state.config.max_upload_quota_mb as i64).saturating_mul(1024 * 1024);

    // Fast pre-check before touching disk so clearly over-quota requests fail without disk I/O
    let precheck_used_bytes: i64 =
        sqlx::query_scalar("SELECT COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_one(&state.db)
            .await?;

    if precheck_used_bytes.saturating_add(size_bytes) > quota_bytes {
        return Err(AppError::PayloadTooLarge(format!(
            "上传存储配额已满（上限 {}MB），请删除旧上传文件后再试",
            state.config.max_upload_quota_mb
        )));
    }

    let id = Uuid::new_v4().to_string();
    let filename = format!("{id}.{ext}");
    let upload_dir = Path::new(&state.config.upload_dir);
    fs::create_dir_all(upload_dir)
        .await
        .map_err(|e| AppError::Internal(format!("create upload dir failed: {e}")))?;

    let file_path = upload_dir.join(&filename);
    fs::write(&file_path, &bytes)
        .await
        .map_err(|e| AppError::Internal(format!("save uploaded file failed: {e}")))?;

    let created_at = Utc::now().to_rfc3339();

    // Exclusive SQLite write transaction (`BEGIN IMMEDIATE`) eliminates concurrent upload TOCTOU quota bypass!
    let tx_result: AppResult<()> = async {
        let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
        let used_bytes: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1",
        )
        .bind(&auth.user_id)
        .fetch_one(&mut *tx)
        .await?;

        if used_bytes.saturating_add(size_bytes) > quota_bytes {
            let _ = tx.rollback().await;
            return Err(AppError::PayloadTooLarge(format!(
                "上传存储配额已满（上限 {}MB），请删除旧上传文件后再试",
                state.config.max_upload_quota_mb
            )));
        }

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
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;
        Ok(())
    }
    .await;

    if let Err(err) = tx_result {
        if let Err(rm_err) = fs::remove_file(&file_path).await {
            if rm_err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    error = %rm_err,
                    user_id = %auth.user_id,
                    path = %file_path.display(),
                    "Failed to remove physical upload file after quota/DB transaction rollback"
                );
            }
        }
        return Err(err);
    }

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
    let target = raw_id.trim();
    if target.is_empty() {
        return Err(AppError::NotFound("上传文件不存在".to_string()));
    }

    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT id, filename FROM uploads WHERE (id = ?1 OR filename = ?1) AND user_id = ?2 LIMIT 1",
    )
    .bind(target)
    .bind(&auth.user_id)
    .fetch_optional(&state.db)
    .await?;

    let Some((id, filename)) = row else {
        return Err(AppError::NotFound("上传文件不存在".to_string()));
    };

    let result = sqlx::query("DELETE FROM uploads WHERE id = ?1 AND user_id = ?2")
        .bind(&id)
        .bind(&auth.user_id)
        .execute(&state.db)
        .await?;

    if result.rows_affected() == 0 {
        return Err(AppError::NotFound("上传文件不存在".to_string()));
    }

    if let Some(safe_name) = Path::new(&filename).file_name() {
        let file_path = Path::new(&state.config.upload_dir).join(safe_name);
        if let Err(err) = fs::remove_file(&file_path).await {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(
                    error = %err,
                    upload_id = %id,
                    user_id = %auth.user_id,
                    path = %file_path.display(),
                    "Failed to delete physical uploaded file from disk during delete_upload"
                );
            }
        }
    }

    Ok(ApiResponse::ok(DeleteIdResponse { deleted: true, id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_validator_blocks_xml_namespaced_tags_events_and_external_refs() {
        let safe_svg = br##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">
            <defs>
                <linearGradient id="g1"><stop offset="0%" stop-color="#3b82f6" stop-opacity="0.9"/></linearGradient>
                <linearGradient id="g2" xlink:href="#g1"/>
                <circle id="dot" cx="12" cy="12" r="8"/>
            </defs>
            <use href="#dot" fill="url(#g2)"/>
        </svg>"##;
        assert!(validate_safe_svg(safe_svg).is_ok());

        for malicious in [
            r#"<svg xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script></svg>"#,
            r#"<svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:script>alert(1)</svg:script></svg:svg>"#,
            r#"<svg xmlns:x="http://www.w3.org/2000/svg"><x:foreignObject><div xmlns="http://www.w3.org/1999/xhtml">xss</div></x:foreignObject></svg>"#,
            r#"<svg xmlns:a="http://www.w3.org/2000/svg"><a:iframe src="https://evil.example.com"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:alert(1)"><rect width="10" height="10"/></a></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:ev="http://example.com/ev"><rect ev:onload="alert(1)" width="10" height="10"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg"><use href="http://evil.example.com/sprite.svg#x"/></svg>"#,
            r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="//evil.example.com/sprite.svg#x"/></svg>"#,
            r#"<?xml-stylesheet type="text/xsl" href="https://evil.example.com/a.xsl"?><svg xmlns="http://www.w3.org/2000/svg"></svg>"#,
        ] {
            assert!(
                validate_safe_svg(malicious.as_bytes()).is_err(),
                "expected SVG validator to reject: {malicious}"
            );
        }
    }
}
