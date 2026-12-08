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
use tokio::{fs, io::AsyncWriteExt};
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
pub const MAX_SVG_UPLOAD_BYTES: usize = 256 * 1024; // 256 KB file size cap for SVG icons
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

fn is_allowed_svg_tag(local_name: &str) -> bool {
    matches!(
        local_name.to_ascii_lowercase().as_str(),
        "svg"
            | "g"
            | "defs"
            | "symbol"
            | "use"
            | "title"
            | "desc"
            | "metadata"
            | "path"
            | "circle"
            | "ellipse"
            | "rect"
            | "line"
            | "polyline"
            | "polygon"
            | "text"
            | "tspan"
            | "textpath"
            | "lineargradient"
            | "radialgradient"
            | "stop"
            | "pattern"
            | "clippath"
            | "mask"
            | "filter"
            | "feblend"
            | "fecolormatrix"
            | "fecomponenttransfer"
            | "fecomposite"
            | "feconvolvematrix"
            | "fediffuselighting"
            | "fedisplacementmap"
            | "fedistantlight"
            | "fedropshadow"
            | "feflood"
            | "fefunca"
            | "fefuncb"
            | "fefuncg"
            | "fefuncr"
            | "fegaussianblur"
            | "femerge"
            | "femergenode"
            | "femorphology"
            | "feoffset"
            | "fepointlight"
            | "fespecularlighting"
            | "fespotlight"
            | "fetile"
            | "feturbulence"
            | "marker"
            | "view"
            | "switch"
            | "style"
    )
}

fn is_allowed_svg_namespace_uri(uri: &str) -> bool {
    let trimmed = uri.trim();
    trimmed.eq_ignore_ascii_case("http://www.w3.org/2000/svg")
        || trimmed.eq_ignore_ascii_case("http://www.w3.org/1999/xlink")
        || trimmed.eq_ignore_ascii_case("http://www.w3.org/XML/1998/namespace")
        || trimmed.eq_ignore_ascii_case("http://www.w3.org/2000/xmlns/")
}

fn xml_numeric_entity_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));?")
            .expect("valid xml numeric entity regex")
    })
}

fn svg_unsafe_css_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)(@import\b|expression\s*\(|-moz-binding\s*:|behavior\s*:|javascript\s*:|vbscript\s*:)"#,
        )
        .expect("valid svg css regex")
    })
}

fn svg_css_url_call_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)url\s*\(\s*["']?\s*([^)"']*)"#).expect("valid svg url() regex")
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

fn contains_dangerous_svg_value(val: &str) -> bool {
    let pass1 = decode_xml_entities_for_scan(val);
    let pass2 = decode_xml_entities_for_scan(&pass1);
    for candidate in [val, &pass1, &pass2] {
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
            return true;
        }
        if svg_unsafe_css_regex().is_match(candidate) {
            return true;
        }
        for caps in svg_css_url_call_regex().captures_iter(candidate) {
            let arg = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let cleaned: String = arg
                .chars()
                .filter(|c| !c.is_control() && !c.is_whitespace())
                .collect();
            if !cleaned.starts_with('#') || cleaned.len() < 2 {
                return true;
            }
        }
    }
    false
}

fn is_xml_name_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':')
}

fn split_xml_qname(qname: &str) -> (Option<&str>, &str) {
    match qname.split_once(':') {
        Some((prefix, local)) => (Some(prefix), local),
        None => (None, qname),
    }
}

/// Strict zero-dependency XML/SVG parser & whitelist validator.
/// Properly tokenizes tags and adjacent attributes even without whitespace separation
/// (defeating `<use href="#ok"xlink:href="https://evil.com/x.svg"/>` regex bypasses).
pub fn validate_safe_svg(bytes: &[u8]) -> AppResult<()> {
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

    let b = trimmed.as_bytes();
    let len = b.len();
    let mut i = 0usize;
    let mut stack: Vec<String> = Vec::new();
    let mut saw_root_svg = false;
    let mut in_style_element = false;
    const MAX_SVG_DEPTH: usize = 64;
    const MAX_SVG_ELEMENTS: usize = 4096;
    let mut element_count = 0usize;

    while i < len {
        if b[i] != b'<' {
            let text_start = i;
            while i < len && b[i] != b'<' {
                i += 1;
            }
            let text_chunk = &trimmed[text_start..i];
            if in_style_element && contains_dangerous_svg_value(text_chunk) {
                return Err(AppError::UnprocessableEntity(
                    "SVG <style> 内容包含不安全的外部引用或脚本".to_string(),
                ));
            }
            continue;
        }

        // Comment `<!-- ... -->`
        if trimmed[i..].starts_with("<!--") {
            let Some(end_rel) = trimmed[i + 4..].find("-->") else {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含未闭合的 XML 注释".to_string(),
                ));
            };
            i += 4 + end_rel + 3;
            continue;
        }

        // Reject DOCTYPE, ENTITY, CDATA, and any `<!...>` declarations
        if trimmed[i..].starts_with("<!") {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件禁止包含 DOCTYPE、ENTITY 或 CDATA 声明".to_string(),
            ));
        }

        // Processing instruction `<?...?>`: ONLY allow `<?xml ...?>`, reject `<?xml-stylesheet ...?>` etc.
        if trimmed[i..].starts_with("<?") {
            let Some(end_rel) = trimmed[i + 2..].find("?>") else {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含未闭合的 XML 处理指令".to_string(),
                ));
            };
            let pi_body = trimmed[i + 2..i + 2 + end_rel].trim_start();
            let pi_target = pi_body
                .split(|c: char| c.is_ascii_whitespace())
                .next()
                .unwrap_or("");
            if !pi_target.eq_ignore_ascii_case("xml") {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件禁止包含非 <?xml?> 的处理指令".to_string(),
                ));
            }
            i += 2 + end_rel + 2;
            continue;
        }

        // Closing tag `</name>`
        if trimmed[i..].starts_with("</") {
            i += 2;
            while i < len && b[i].is_ascii_whitespace() {
                i += 1;
            }
            let name_start = i;
            while i < len && is_xml_name_char(b[i]) {
                i += 1;
            }
            let close_qname = &trimmed[name_start..i];
            if close_qname.is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含非法的闭合标签".to_string(),
                ));
            }
            while i < len && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || b[i] != b'>' {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件闭合标签格式错误".to_string(),
                ));
            }
            i += 1;

            let Some(expected) = stack.pop() else {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含多余的闭合标签".to_string(),
                ));
            };
            if !expected.eq_ignore_ascii_case(close_qname) {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件标签嵌套不匹配".to_string(),
                ));
            }
            let (_, local) = split_xml_qname(close_qname);
            if local.eq_ignore_ascii_case("style") {
                in_style_element = false;
            }
            continue;
        }

        // Opening or self-closing tag `<name ...>`
        i += 1; // skip '<'
        let name_start = i;
        while i < len && is_xml_name_char(b[i]) {
            i += 1;
        }
        let tag_qname = &trimmed[name_start..i];
        if tag_qname.is_empty() {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件包含非法标签名".to_string(),
            ));
        }

        element_count += 1;
        if element_count > MAX_SVG_ELEMENTS {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件元素数量超出安全上限".to_string(),
            ));
        }

        let (_, tag_local) = split_xml_qname(tag_qname);
        if !is_allowed_svg_tag(tag_local) {
            return Err(AppError::UnprocessableEntity(
                "SVG 文件包含不允许的标签、外部引用或脚本属性".to_string(),
            ));
        }

        if stack.is_empty() {
            if saw_root_svg || !tag_local.eq_ignore_ascii_case("svg") {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件缺少合法的 <svg> 根节点结构".to_string(),
                ));
            }
            saw_root_svg = true;
        }

        // Parse attributes strictly (no whitespace required between closing quote and next attribute!)
        let mut self_closing = false;
        loop {
            while i < len && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含未闭合的标签".to_string(),
                ));
            }
            if b[i] == b'>' {
                i += 1;
                break;
            }
            if b[i] == b'/' {
                if i + 1 < len && b[i + 1] == b'>' {
                    self_closing = true;
                    i += 2;
                    break;
                }
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件标签内包含非法字符 '/'".to_string(),
                ));
            }

            let attr_start = i;
            while i < len && is_xml_name_char(b[i]) {
                i += 1;
            }
            let attr_qname = &trimmed[attr_start..i];
            if attr_qname.is_empty() {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含非法的属性名称".to_string(),
                ));
            }

            while i < len && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || b[i] != b'=' {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件属性缺少 '=' 赋值符".to_string(),
                ));
            }
            i += 1;
            while i < len && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || (b[i] != b'"' && b[i] != b'\'') {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件属性值必须使用引号包裹".to_string(),
                ));
            }
            let quote = b[i];
            i += 1;
            let val_start = i;
            while i < len && b[i] != quote {
                i += 1;
            }
            if i >= len {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件属性值引号未闭合".to_string(),
                ));
            }
            let raw_val = &trimmed[val_start..i];
            i += 1; // skip closing quote

            let (attr_prefix, attr_local) = split_xml_qname(attr_qname);
            let attr_local_lower = attr_local.to_ascii_lowercase();

            // 1. Block all event handler attributes (`on*`, including namespaced `ev:onload`)
            if attr_local_lower.starts_with("on") {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件禁止包含事件处理器脚本属性".to_string(),
                ));
            }

            // 2. Validate XML namespace URIs (`xmlns` / `xmlns:*`)
            if attr_qname.eq_ignore_ascii_case("xmlns")
                || attr_prefix.is_some_and(|p| p.eq_ignore_ascii_case("xmlns"))
            {
                let decoded = decode_xml_entities_for_scan(raw_val);
                if !is_allowed_svg_namespace_uri(&decoded) {
                    return Err(AppError::UnprocessableEntity(
                        "SVG 文件包含不允许的 XML 命名空间声明".to_string(),
                    ));
                }
                continue;
            }

            // 3. Strictly restrict `href` / `xlink:href` / `src` to internal `#id` fragments
            if attr_local_lower == "href" || attr_local_lower == "src" {
                let pass1 = decode_xml_entities_for_scan(raw_val);
                let pass2 = decode_xml_entities_for_scan(&pass1);
                for candidate in [raw_val, &pass1, &pass2] {
                    let cleaned: String = candidate
                        .chars()
                        .filter(|c| !c.is_control() && !c.is_whitespace())
                        .collect();
                    if !cleaned.starts_with('#') || cleaned.len() < 2 {
                        return Err(AppError::UnprocessableEntity(
                            "SVG 文件的 href/src 属性仅允许引用内部 #id 片段".to_string(),
                        ));
                    }
                }
                continue;
            }

            // 4. Reject dangerous scripts, CSS expressions, or external `url(...)` in any attribute value
            if contains_dangerous_svg_value(raw_val) {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件包含不安全的脚本协议或外部资源引用".to_string(),
                ));
            }
        }

        if !self_closing {
            if stack.len() >= MAX_SVG_DEPTH {
                return Err(AppError::UnprocessableEntity(
                    "SVG 文件嵌套层级过深".to_string(),
                ));
            }
            if tag_local.eq_ignore_ascii_case("style") {
                in_style_element = true;
            }
            stack.push(tag_qname.to_string());
        }
    }

    if !saw_root_svg || !stack.is_empty() {
        return Err(AppError::UnprocessableEntity(
            "SVG 文件缺少合法的 <svg> 根节点结构".to_string(),
        ));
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

async fn remove_file_quietly(path: &Path) {
    if let Err(rm_err) = fs::remove_file(path).await {
        if rm_err.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(
                error = %rm_err,
                path = %path.display(),
                "Failed to remove temporary or rolled-back upload file"
            );
        }
    }
}

enum StagedUpload {
    /// Small SVG icon buffered in memory for full XML validation (<= 256KB)
    InMemory(Vec<u8>),
    /// Raster image streamed directly to a temporary file on disk to avoid 10MB RAM spikes
    TempFile {
        path: std::path::PathBuf,
        size: usize,
        header: Vec<u8>,
    },
}

async fn upload_image(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> AppResult<Json<ApiResponse<UploadResponse>>> {
    let mut explicit_purpose: Option<String> = None;
    let mut staged: Option<StagedUpload> = None;
    let mut original_name = "upload".to_string();
    let mut resolved_type: Option<(&'static str, &'static str)> = None;

    let upload_dir = Path::new(&state.config.upload_dir);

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
                        if let Some(StagedUpload::TempFile { path, .. }) = staged.take() {
                            remove_file_quietly(&path).await;
                        }
                        return Err(AppError::BadRequest(
                            "purpose 仅支持 wallpaper、icon 或 avatar".to_string(),
                        ));
                    }
                    if resolved_type.is_some_and(|(ext, _)| ext == "svg") && trimmed != "icon" {
                        if let Some(StagedUpload::TempFile { path, .. }) = staged.take() {
                            remove_file_quietly(&path).await;
                        }
                        return Err(AppError::UnprocessableEntity(
                            "SVG 文件仅允许用于图标上传".to_string(),
                        ));
                    }
                    explicit_purpose = Some(trimmed.to_string());
                }
            }
            "file" => {
                if staged.is_some() {
                    if let Some(StagedUpload::TempFile { path, .. }) = staged.take() {
                        remove_file_quietly(&path).await;
                    }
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
                if img_type.0 == "svg" {
                    let mut buf = Vec::new();
                    while let Some(chunk) = field.chunk().await.map_err(|e| {
                        let msg = e.to_string();
                        if msg.to_ascii_lowercase().contains("length limit")
                            || msg.to_ascii_lowercase().contains("too large")
                        {
                            AppError::PayloadTooLarge("SVG 图标文件大小不能超过 256KB".to_string())
                        } else {
                            AppError::BadRequest(format!("读取上传文件失败: {e}"))
                        }
                    })? {
                        if buf.len().saturating_add(chunk.len()) > MAX_SVG_UPLOAD_BYTES {
                            return Err(AppError::PayloadTooLarge(
                                "SVG 图标文件大小不能超过 256KB".to_string(),
                            ));
                        }
                        buf.extend_from_slice(&chunk);
                    }
                    staged = Some(StagedUpload::InMemory(buf));
                } else {
                    // Stream raster image directly to a temporary file on disk to avoid 10MB RAM buffering
                    fs::create_dir_all(upload_dir).await.map_err(|e| {
                        AppError::Internal(format!("create upload dir failed: {e}"))
                    })?;
                    let tmp_path =
                        upload_dir.join(format!(".tmp-{}.{}", Uuid::new_v4(), img_type.0));
                    let mut tmp_file = fs::File::create(&tmp_path).await.map_err(|e| {
                        AppError::Internal(format!("create temp upload file failed: {e}"))
                    })?;

                    let mut total_size = 0usize;
                    let mut header = Vec::with_capacity(16);
                    let stream_res: AppResult<()> = async {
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
                            if total_size.saturating_add(chunk.len()) > MAX_UPLOAD_BYTES {
                                return Err(AppError::PayloadTooLarge(
                                    "上传文件大小不能超过 10MB".to_string(),
                                ));
                            }
                            if header.len() < 16 {
                                let take = (16 - header.len()).min(chunk.len());
                                header.extend_from_slice(&chunk[..take]);
                            }
                            tmp_file.write_all(&chunk).await.map_err(|e| {
                                AppError::Internal(format!("write temp upload file failed: {e}"))
                            })?;
                            total_size = total_size.saturating_add(chunk.len());
                        }
                        tmp_file.flush().await.map_err(|e| {
                            AppError::Internal(format!("flush temp upload file failed: {e}"))
                        })?;
                        Ok(())
                    }
                    .await;

                    if let Err(err) = stream_res {
                        drop(tmp_file);
                        remove_file_quietly(&tmp_path).await;
                        return Err(err);
                    }

                    staged = Some(StagedUpload::TempFile {
                        path: tmp_path,
                        size: total_size,
                        header,
                    });
                }
            }
            _ => {}
        }
    }

    let purpose = explicit_purpose.unwrap_or_else(|| "wallpaper".to_string());
    let Some(staged_upload) = staged else {
        return Err(AppError::BadRequest("缺少上传文件字段 file".to_string()));
    };

    let (ext, mime_type) = match resolved_type {
        Some(t) => t,
        None => {
            if let StagedUpload::TempFile { path, .. } = staged_upload {
                remove_file_quietly(&path).await;
            }
            return Err(AppError::UnprocessableEntity(
                "无法识别上传文件的图片类型".to_string(),
            ));
        }
    };

    let file_len = match &staged_upload {
        StagedUpload::InMemory(b) => b.len(),
        StagedUpload::TempFile { size, .. } => *size,
    };
    if file_len == 0 {
        if let StagedUpload::TempFile { path, .. } = staged_upload {
            remove_file_quietly(&path).await;
        }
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

    let magic_res = match &staged_upload {
        StagedUpload::InMemory(bytes) => validate_magic_bytes(ext, bytes),
        StagedUpload::TempFile { header, .. } => validate_magic_bytes(ext, header),
    };
    if let Err(err) = magic_res {
        if let StagedUpload::TempFile { path, .. } = staged_upload {
            remove_file_quietly(&path).await;
        }
        return Err(err);
    }

    let size_bytes = file_len as i64;
    let quota_bytes = (state.config.max_upload_quota_mb as i64).saturating_mul(1024 * 1024);

    // Fast pre-check before touching final path so clearly over-quota requests fail fast
    let precheck_used_bytes: i64 =
        sqlx::query_scalar("SELECT COALESCE(SUM(size_bytes), 0) FROM uploads WHERE user_id = ?1")
            .bind(&auth.user_id)
            .fetch_one(&state.read_db)
            .await?;

    if precheck_used_bytes.saturating_add(size_bytes) > quota_bytes {
        if let StagedUpload::TempFile { path, .. } = staged_upload {
            remove_file_quietly(&path).await;
        }
        return Err(AppError::PayloadTooLarge(format!(
            "上传存储配额已满（上限 {}MB），请删除旧上传文件后再试",
            state.config.max_upload_quota_mb
        )));
    }

    let id = Uuid::new_v4().to_string();
    let filename = format!("{id}.{ext}");
    fs::create_dir_all(upload_dir)
        .await
        .map_err(|e| AppError::Internal(format!("create upload dir failed: {e}")))?;

    let file_path = upload_dir.join(&filename);
    match staged_upload {
        StagedUpload::InMemory(bytes) => {
            fs::write(&file_path, &bytes)
                .await
                .map_err(|e| AppError::Internal(format!("save uploaded file failed: {e}")))?;
        }
        StagedUpload::TempFile { path: tmp_path, .. } => {
            if let Err(err) = fs::rename(&tmp_path, &file_path).await {
                remove_file_quietly(&tmp_path).await;
                return Err(AppError::Internal(format!(
                    "finalize uploaded file failed: {err}"
                )));
            }
        }
    }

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
        remove_file_quietly(&file_path).await;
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
