use url::Url;

/// Maximum byte length permitted for HTTP/HTTPS URLs across validators and favorites.
pub const MAX_URL_LENGTH: usize = 2048;

/// Check whether `raw` is a valid frontend IndexedDB asset handle (`idb://wp-...` or `idb://icon-...`).
pub fn is_safe_idb_asset_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("idb://wp-")
        .or_else(|| trimmed.strip_prefix("idb://icon-"));
    match rest {
        Some(token) => {
            (6..=64).contains(&token.len())
                && token
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        }
        None => false,
    }
}

/// Check whether `raw` is a safe same-origin relative asset path (`/uploads/...` only).
/// Enforces a strict path-segment character whitelist (`[A-Za-z0-9._-]`) and rejects
/// `..`, `\\`, `//`, control/whitespace characters, percent-encoding (`%2e`/`%2f`/`%5c`), `?`, and `#`.
pub fn is_safe_relative_asset_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("/uploads/") else {
        return false;
    };
    if rest.is_empty()
        || trimmed.starts_with("//")
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.contains('%')
        || trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }

    rest.split('/').all(|segment| {
        !segment.is_empty()
            && segment != "."
            && segment != ".."
            && segment
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    })
}

/// Check whether `raw` is a safe raster `data:image/(png|jpeg|jpg|webp|gif|ico|x-icon);base64,...` URI.
/// Explicitly rejects `data:image/svg+xml`, `data:text/html`, any whitespace inside the header
/// before `,` (preventing `"data: image/png;base64,"` prefix bypasses), and any non-raster media type.
/// Only ASCII whitespace inside the base64 payload is ignored.
pub fn is_safe_raster_data_image_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2 * 1024 * 1024
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }

    let Some((header, raw_payload)) = trimmed.split_once(',') else {
        return false;
    };
    if header.chars().any(|c| c.is_whitespace()) {
        return false;
    }

    if !matches!(
        header.to_ascii_lowercase().as_str(),
        "data:image/png;base64"
            | "data:image/jpeg;base64"
            | "data:image/jpg;base64"
            | "data:image/webp;base64"
            | "data:image/gif;base64"
            | "data:image/ico;base64"
            | "data:image/x-icon;base64"
            | "data:image/vnd.microsoft.icon;base64"
    ) {
        return false;
    }

    let mut has_payload_byte = false;
    for b in raw_payload.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if !(b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')) {
            return false;
        }
        has_payload_byte = true;
    }
    has_payload_byte
}

/// Check whether `raw` is a safe `http://` or `https://` URL (supporting `{query}` search templates)
/// bounded by `MAX_URL_LENGTH` (2048 bytes).
pub fn is_safe_http_or_https_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_URL_LENGTH
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return false;
    }

    let candidate = trimmed.replace("{query}", "q").replace(' ', "%20");
    match Url::parse(&candidate) {
        Ok(parsed) => {
            matches!(parsed.scheme(), "http" | "https")
                && parsed.host_str().is_some_and(|h| !h.is_empty())
        }
        Err(_) => false,
    }
}

/// Check whether `raw` is a safe CSS hex color, functional color (`rgb`/`hsl`/`oklch`),
/// safe CSS color/theme keyword, or CSS gradient (`linear-gradient`, `radial-gradient`, `conic-gradient`)
/// free of `url()` or escapes.
pub fn is_safe_css_color_or_gradient(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(|c| c.is_control()) {
        return false;
    }

    if let Some(hex) = trimmed.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }

    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "transparent"
            | "currentcolor"
            | "inherit"
            | "initial"
            | "unset"
            | "white"
            | "black"
            | "red"
            | "green"
            | "blue"
            | "yellow"
            | "orange"
            | "purple"
            | "pink"
            | "gray"
            | "grey"
            | "cyan"
            | "teal"
            | "indigo"
            | "violet"
            | "amber"
            | "sky"
            | "emerald"
            | "rose"
            | "slate"
    ) {
        return true;
    }

    let allowed_fn = [
        "rgb(",
        "rgba(",
        "hsl(",
        "hsla(",
        "oklch(",
        "oklab(",
        "linear-gradient(",
        "radial-gradient(",
        "conic-gradient(",
        "repeating-linear-gradient(",
        "repeating-radial-gradient(",
        "repeating-conic-gradient(",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix));

    if !allowed_fn || !lower.ends_with(')') {
        return false;
    }

    if lower.contains("url(")
        || lower.contains("image-set(")
        || lower.contains("expression(")
        || lower.contains("import")
    {
        return false;
    }

    let mut depth: i32 = 0;
    for ch in trimmed.chars() {
        if !(ch.is_ascii_alphanumeric()
            || matches!(
                ch,
                ' ' | '#' | '%' | '.' | ',' | '(' | ')' | '+' | '-' | '/'
            ))
        {
            return false;
        }
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth -= 1;
            if depth < 0 {
                return false;
            }
        }
    }

    depth == 0
}

/// Check whether `raw` is a safe `https://` URL bounded by `MAX_URL_LENGTH` (2048 bytes).
pub fn is_safe_https_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_URL_LENGTH
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }
    if trimmed.len() <= 8
        || !trimmed
            .as_bytes()
            .get(..8)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"https://"))
    {
        return false;
    }
    match Url::parse(trimmed) {
        Ok(parsed) => {
            parsed.scheme() == "https" && parsed.host_str().is_some_and(|h| !h.is_empty())
        }
        Err(_) => false,
    }
}

/// Validate custom font URLs (`https://` or `/uploads/` only, aligned with `BASELINE_CSP` `font-src 'self' data: https:;`).
pub fn validate_safe_font_url(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > MAX_URL_LENGTH {
        return Err(format!("{field_label}长度不能超过 {MAX_URL_LENGTH} 个字符"));
    }
    if is_safe_https_url(trimmed) || is_safe_relative_asset_path(trimmed) {
        Ok(())
    } else {
        Err(format!(
            "{field_label}仅支持 https:// 或 /uploads/ 站内路径（与内容安全策略 font-src 对齐）"
        ))
    }
}

/// Validate external link or custom font URLs (`http://`, `https://`, or `/uploads/`).
pub fn validate_safe_link_or_font_url(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if trimmed.len() > MAX_URL_LENGTH {
        return Err(format!("{field_label}长度不能超过 {MAX_URL_LENGTH} 个字符"));
    }
    if is_safe_http_or_https_url(trimmed) || is_safe_relative_asset_path(trimmed) {
        Ok(())
    } else {
        Err(format!(
            "{field_label}包含不安全的 URL 协议，仅支持 http://、https:// 或 /uploads/ 站内路径"
        ))
    }
}

/// Validate icon values (`http://`, `https://`, `/uploads/`, `idb://icon-...`, safe raster `data:image/...`, or plain icon slug).
pub fn validate_safe_icon_value(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if is_safe_http_or_https_url(trimmed)
        || is_safe_relative_asset_path(trimmed)
        || is_safe_idb_asset_url(trimmed)
        || is_safe_raster_data_image_url(trimmed)
    {
        return Ok(());
    }

    // Allow short plain icon tokens/emojis without scheme separator or HTML/path metacharacters
    let is_plain_slug = trimmed.chars().count() <= 64
        && !trimmed.contains(':')
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains('<')
        && !trimmed.contains('>')
        && !trimmed.chars().any(|c| c.is_control() || c.is_whitespace());

    if is_plain_slug {
        Ok(())
    } else {
        Err(format!(
            "{field_label}包含不安全的 URL 协议，拒绝 javascript:/data:image/svg+xml 等危险内容"
        ))
    }
}

/// Validate wallpaper `url`/`value`/`thumbnail` according to optional `wp_type` (`image`, `bing`, `solid`, `gradient`).
pub fn validate_safe_wallpaper_value(
    raw: &str,
    wp_type: Option<&str>,
    field_label: &str,
) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field_label}不能为空"));
    }

    let is_safe_asset = is_safe_http_or_https_url(trimmed)
        || is_safe_relative_asset_path(trimmed)
        || is_safe_idb_asset_url(trimmed)
        || is_safe_raster_data_image_url(trimmed);

    match wp_type {
        Some("image" | "bing") => {
            if is_safe_asset {
                Ok(())
            } else {
                Err(format!(
                    "{field_label}包含不安全的 URL 协议，仅支持 http://、https://、/uploads/ 或安全光栅图片"
                ))
            }
        }
        _ => {
            if is_safe_asset || is_safe_css_color_or_gradient(trimmed) {
                Ok(())
            } else {
                Err(format!(
                    "{field_label}包含不安全的协议或样式，仅支持 http://、https://、/uploads/、安全光栅图片或纯色/渐变"
                ))
            }
        }
    }
}

pub fn validate_optional_css_color(raw: &str, field_label: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if is_safe_css_color_or_gradient(trimmed) {
        Ok(())
    } else {
        Err(format!("{field_label}包含不安全的颜色或渐变格式"))
    }
}

pub fn validate_unit_ratio(val: f64, field_label: &str) -> Result<(), String> {
    if !val.is_finite() || !(0.0..=1.0).contains(&val) {
        return Err(format!("{field_label}必须在 0.0 到 1.0 范围内"));
    }
    Ok(())
}

/// Iteratively verify that a `serde_json::Value` tree does not exceed `max_depth` nested containers.
pub fn validate_json_value_depth(
    root: &serde_json::Value,
    max_depth: usize,
    field_label: &str,
) -> Result<(), String> {
    let mut stack: Vec<(&serde_json::Value, usize)> = vec![(root, 0)];
    while let Some((node, depth)) = stack.pop() {
        match node {
            serde_json::Value::Array(items) => {
                let next_depth = depth + 1;
                if next_depth > max_depth {
                    return Err(format!(
                        "{field_label} JSON 嵌套层级不能超过 {max_depth} 层"
                    ));
                }
                for child in items {
                    stack.push((child, next_depth));
                }
            }
            serde_json::Value::Object(map) => {
                let next_depth = depth + 1;
                if next_depth > max_depth {
                    return Err(format!(
                        "{field_label} JSON 嵌套层级不能超过 {max_depth} 层"
                    ));
                }
                for child in map.values() {
                    stack.push((child, next_depth));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn is_safe_blob_asset_url(raw: &str) -> bool {
    is_safe_blob_asset_url_for_origins(raw, &[])
}

/// Check whether `raw` is a safe `blob:` asset URL from loopback dev origins, browser extension origins,
/// or a configured trusted production `https://` origin (`allowed_origins`), rejecting third-party `blob:https://...`.
pub fn is_safe_blob_asset_url_for_origins(raw: &str, allowed_origins: &[String]) -> bool {
    let trimmed = raw.trim();
    if trimmed.len() <= 5
        || trimmed.len() > 2048
        || !trimmed
            .as_bytes()
            .get(..5)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"blob:"))
        || trimmed.contains("..")
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return false;
    }
    match Url::parse(&trimmed[5..]) {
        Ok(inner) => match inner.scheme() {
            "http" => inner
                .host_str()
                .is_some_and(crate::config::is_loopback_host),
            "https" => {
                if !inner.username().is_empty() || inner.password().is_some() {
                    return false;
                }
                let inner_origin = inner.origin().ascii_serialization();
                allowed_origins.iter().any(|allowed| {
                    let norm = allowed.trim().trim_end_matches('/');
                    norm.eq_ignore_ascii_case(&inner_origin)
                })
            }
            "chrome-extension" | "moz-extension" => inner
                .host_str()
                .is_some_and(crate::is_valid_extension_id_token),
            _ => false,
        },
        Err(_) => false,
    }
}

/// Check whether `raw` is an allowed asset URL inside user `custom_css` (`url(...)` / `image-set(...)`).
/// Only permits `/uploads/...` (excluding `/api/`), `idb://...`, `blob:...`, and safe raster `data:image/...;base64,...`.
pub fn is_safe_custom_css_asset_url(raw: &str) -> bool {
    is_safe_custom_css_asset_url_for_origins(raw, &[])
}

pub fn is_safe_custom_css_asset_url_for_origins(raw: &str, allowed_origins: &[String]) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(|c| c.is_control())
        || trimmed.contains('"')
        || trimmed.contains('\'')
        || trimmed.contains('(')
        || trimmed.contains(')')
    {
        return false;
    }

    if trimmed.starts_with("/uploads/") {
        return is_safe_relative_asset_path(trimmed);
    }

    is_safe_idb_asset_url(trimmed)
        || is_safe_blob_asset_url_for_origins(trimmed, allowed_origins)
        || is_safe_raster_data_image_url(trimmed)
}
