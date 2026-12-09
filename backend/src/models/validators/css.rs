use std::sync::OnceLock;

use regex::Regex;

use super::url::is_safe_custom_css_asset_url_for_origins;

pub const MAX_CUSTOM_CSS_BYTES: usize = 64 * 1024;
pub const MAX_CUSTOM_CSS_CHARS: usize = MAX_CUSTOM_CSS_BYTES;

fn is_illegal_css_control_char(ch: char) -> bool {
    let code = ch as u32;
    code <= 0x08 || code == 0x0B || code == 0x0C || (0x0E..=0x1F).contains(&code) || code == 0x7F
}

fn is_css_newline(ch: char) -> bool {
    matches!(ch, '\n' | '\r' | '\x0C')
}

fn is_css_whitespace(ch: char) -> bool {
    matches!(ch, ' ' | '\t' | '\n' | '\r' | '\x0C')
}

fn decode_css_hex_escape(chars: &[char], hex_start: usize) -> Result<(char, usize), String> {
    let len = chars.len();
    let mut end = hex_start;
    while end < len && end - hex_start < 6 && chars[end].is_ascii_hexdigit() {
        end += 1;
    }
    let hex_str: String = chars[hex_start..end].iter().collect();
    let cp = u32::from_str_radix(&hex_str, 16)
        .map_err(|_| "自定义 CSS 包含无效的十六进制转义".to_string())?;

    if cp == 0 || cp > 0x10FFFF || (0xD800..=0xDFFF).contains(&cp) || cp <= 0x1F || cp == 0x7F {
        return Err("自定义 CSS 包含非法的十六进制控制字符转义".to_string());
    }
    let decoded =
        char::from_u32(cp).ok_or_else(|| "自定义 CSS 包含无效的 Unicode 转义码位".to_string())?;

    if end < len && is_css_whitespace(chars[end]) {
        if chars[end] == '\r' && end + 1 < len && chars[end + 1] == '\n' {
            end += 2;
        } else {
            end += 1;
        }
    }

    Ok((decoded, end))
}

/// Strip CSS comments and normalize CSS Syntax Level 3 hex/backslash escapes outside & inside quoted strings.
pub(crate) fn normalize_css_for_security_scan(css: &str) -> Result<String, String> {
    let chars: Vec<char> = css.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(css.len());
    let mut i = 0usize;

    while i < len {
        let ch = chars[i];

        // 1. Strip block comments `/* ... */` outside strings (defeats `u/**/rl(...)` & `@/**/import`);
        //    fail-closed on unclosed `/*` comments.
        if ch == '/' && i + 1 < len && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < len && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            } else {
                return Err("自定义 CSS 包含未闭合的注释（/*）".to_string());
            }
            continue;
        }

        // 2. Quoted strings ("..." or '...') -> normalize to double-quoted string with escapes decoded
        if ch == '"' || ch == '\'' {
            let quote = ch;
            i += 1;
            let mut decoded_str = String::new();
            let mut closed = false;

            while i < len {
                let sc = chars[i];
                if sc == quote {
                    closed = true;
                    i += 1;
                    break;
                }
                if is_css_newline(sc) {
                    return Err("自定义 CSS 包含未闭合的跨行字符串引号".to_string());
                }
                if sc == '\\' {
                    if i + 1 >= len {
                        return Err("自定义 CSS 字符串末尾包含悬空反斜杠".to_string());
                    }
                    let next = chars[i + 1];
                    if is_css_newline(next) {
                        i += if next == '\r' && i + 2 < len && chars[i + 2] == '\n' {
                            3
                        } else {
                            2
                        };
                        continue;
                    }
                    if next.is_ascii_hexdigit() {
                        let (decoded_ch, next_idx) = decode_css_hex_escape(&chars, i + 1)?;
                        decoded_str.push(decoded_ch);
                        i = next_idx;
                        continue;
                    }
                    decoded_str.push(next);
                    i += 2;
                    continue;
                }
                decoded_str.push(sc);
                i += 1;
            }

            if !closed {
                return Err("自定义 CSS 包含未闭合的字符串引号".to_string());
            }

            out.push('"');
            for dc in decoded_str.chars() {
                if dc == '\\' || dc == '"' {
                    out.push('\\');
                }
                out.push(dc);
            }
            out.push('"');
            continue;
        }

        // 3. Backslash escapes outside strings
        if ch == '\\' {
            if i + 1 >= len {
                return Err("自定义 CSS 末尾包含悬空转义反斜杠".to_string());
            }
            let next = chars[i + 1];
            if is_css_newline(next) {
                out.push(' ');
                i += if next == '\r' && i + 2 < len && chars[i + 2] == '\n' {
                    3
                } else {
                    2
                };
                continue;
            }
            if next.is_ascii_hexdigit() {
                let (decoded_ch, next_idx) = decode_css_hex_escape(&chars, i + 1)?;
                out.push(decoded_ch);
                i = next_idx;
                continue;
            }
            if next.is_ascii_alphanumeric()
                || matches!(next, '_' | '-' | '@')
                || (next as u32) >= 0x80
            {
                out.push(next);
                i += 2;
                continue;
            }
            if matches!(
                next,
                ':' | '.' | '/' | '[' | ']' | '%' | '#' | '!' | '+' | '~' | '*'
            ) {
                out.push('\\');
                out.push(next);
                i += 2;
                continue;
            }
            return Err("自定义 CSS 包含不允许的语法分隔符转义".to_string());
        }

        out.push(ch);
        i += 1;
    }

    Ok(out)
}

fn find_matching_closing_paren(css: &str, content_start: usize) -> Option<usize> {
    let bytes = css.as_bytes();
    let len = bytes.len();
    let mut depth = 1usize;
    let mut i = content_start;

    while i < len {
        let b = bytes[i];
        if b == b'"' || b == b'\'' {
            let quote = b;
            i += 1;
            while i < len {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == quote {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if b == b'\\' {
            i += 2;
            continue;
        }
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn unescape_normalized_css_quoted(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn extract_css_url_argument(raw_arg: &str) -> Result<String, String> {
    let trimmed = raw_arg.trim();
    if trimmed.is_empty() {
        return Err("自定义 CSS url() 不能为空".to_string());
    }
    if (trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2)
        || (trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2)
    {
        Ok(unescape_normalized_css_quoted(
            &trimmed[1..trimmed.len() - 1],
        ))
    } else if trimmed
        .chars()
        .any(|c| matches!(c, '"' | '\'' | '(' | ')') || c.is_whitespace())
    {
        Err("自定义 CSS 未加引号的 url() 包含非法字符".to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn css_style_breakout_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)<\s*/?\s*style\b|<!--|-->").expect("valid css style breakout regex")
    })
}

fn css_dangerous_at_rule_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)@\s*(?:import|charset|namespace)\b").expect("valid css at-rule regex")
    })
}

fn css_legacy_script_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\bexpression\s*\(|-moz-binding\s*:|(?:^|[;{\s])behavior\s*:|javascript\s*:|vbscript\s*:)",
        )
        .expect("valid css legacy script regex")
    })
}

fn css_url_fn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)url\s*\(").expect("valid css url() regex"))
}

fn css_image_set_fn_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:-(?:webkit|moz|o|ms)-)?image-set\s*\(")
            .expect("valid css image-set() regex")
    })
}

fn css_type_fn_prefix_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"^(?i)type\s*\(\s*"([^"]*)"\s*\)"#).expect("valid css type() regex")
    })
}

fn css_valid_image_mime_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?i)image/[a-z0-9.+-]+$").expect("valid image mime regex"))
}

/// Zero-trust server-side validator for `LayoutSettings.custom_css`, aligned with `frontend/src/utils/cssSafety.ts`.
pub fn validate_safe_custom_css(raw_css: &str) -> Result<(), String> {
    validate_safe_custom_css_with_origins(raw_css, &[])
}

pub fn validate_safe_custom_css_with_origins(
    raw_css: &str,
    allowed_origins: &[String],
) -> Result<(), String> {
    if raw_css.len() > MAX_CUSTOM_CSS_BYTES {
        return Err(format!(
            "自定义 CSS 大小不能超过 {} 字节（64KB）",
            MAX_CUSTOM_CSS_BYTES
        ));
    }

    if raw_css.chars().any(is_illegal_css_control_char) {
        return Err("自定义 CSS 包含非法控制字符".to_string());
    }

    if raw_css.trim().is_empty() {
        return Ok(());
    }

    if css_style_breakout_regex().is_match(raw_css) {
        return Err("自定义 CSS 严禁包含 <style> 标签或 HTML 注释闭合结构".to_string());
    }

    let normalized = normalize_css_for_security_scan(raw_css)?;
    if normalized.trim().is_empty() {
        return Ok(());
    }

    if css_style_breakout_regex().is_match(&normalized) {
        return Err("自定义 CSS 转义还原后包含非法的 <style> 标签突破内容".to_string());
    }

    if css_dangerous_at_rule_regex().is_match(&normalized) {
        return Err("自定义 CSS 禁止使用 @import、@charset 或 @namespace 规则".to_string());
    }

    if css_legacy_script_regex().is_match(&normalized) {
        return Err(
            "自定义 CSS 包含不安全的脚本协议或表达式（如 expression/javascript:）".to_string(),
        );
    }

    // 1. Validate every standalone or nested `url(...)` call
    let norm_bytes = normalized.as_bytes();
    let mut url_cursor = 0usize;
    while url_cursor < normalized.len() {
        let Some(mat) = css_url_fn_regex().find_at(&normalized, url_cursor) else {
            break;
        };
        let start = mat.start();
        if start > 0 {
            let prev = norm_bytes[start - 1];
            if prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'-' {
                url_cursor = mat.end();
                continue;
            }
        }
        let body_start = mat.end();
        let close_idx = find_matching_closing_paren(&normalized, body_start)
            .ok_or_else(|| "自定义 CSS 包含未闭合的 url() 函数".to_string())?;
        let candidate = extract_css_url_argument(&normalized[body_start..close_idx])?;
        if !is_safe_custom_css_asset_url_for_origins(&candidate, allowed_origins) {
            return Err(
                "自定义 CSS url() 仅允许引用安全的 /uploads/、idb://、blob: 或光栅 data:image/ 资源，禁止外部链接或 /api/ 请求"
                    .to_string(),
            );
        }
        url_cursor = close_idx + 1;
    }

    // 2. Validate every `image-set(...)` / `-webkit-image-set(...)` (including bare string URLs)
    let mut iset_cursor = 0usize;
    while iset_cursor < normalized.len() {
        let Some(mat) = css_image_set_fn_regex().find_at(&normalized, iset_cursor) else {
            break;
        };
        let start = mat.start();
        if start > 0 {
            let prev = norm_bytes[start - 1];
            if prev.is_ascii_alphanumeric() || prev == b'_' {
                iset_cursor = mat.end();
                continue;
            }
        }
        let body_start = mat.end();
        let close_idx = find_matching_closing_paren(&normalized, body_start)
            .ok_or_else(|| "自定义 CSS 包含未闭合的 image-set() 函数".to_string())?;
        validate_image_set_body(&normalized[body_start..close_idx], allowed_origins)?;
        iset_cursor = close_idx + 1;
    }

    Ok(())
}

fn validate_image_set_body(body: &str, allowed_origins: &[String]) -> Result<(), String> {
    if body.trim().is_empty() {
        return Err("自定义 CSS image-set() 内容不能为空".to_string());
    }

    let bytes = body.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut has_valid_image = false;

    while i < len {
        let rest = &body[i..];

        // 1. Skip safe `type("image/webp")` MIME descriptors
        if (i == 0
            || !(bytes[i - 1].is_ascii_alphanumeric()
                || bytes[i - 1] == b'_'
                || bytes[i - 1] == b'-'))
            && rest.len() >= 5
            && rest
                .as_bytes()
                .get(..4)
                .is_some_and(|b| b.eq_ignore_ascii_case(b"type"))
        {
            if let Some(caps) = css_type_fn_prefix_regex().captures(rest) {
                let mime = caps.get(1).map(|m| m.as_str().trim()).unwrap_or("");
                if !css_valid_image_mime_regex().is_match(mime) {
                    return Err("自定义 CSS image-set() 包含非法的 type() 媒体类型".to_string());
                }
                i += caps.get(0).unwrap().end();
                continue;
            }
        }

        // 2. Explicit `url(...)` inside `image-set(...)` (already validated above, just skip past `)`)
        if (i == 0
            || !(bytes[i - 1].is_ascii_alphanumeric()
                || bytes[i - 1] == b'_'
                || bytes[i - 1] == b'-'))
            && rest.len() >= 4
            && rest
                .as_bytes()
                .get(..3)
                .is_some_and(|b| b.eq_ignore_ascii_case(b"url"))
        {
            if let Some(mat) = css_url_fn_regex().find(rest) {
                if mat.start() == 0 {
                    let arg_start = i + mat.end();
                    let arg_close = find_matching_closing_paren(body, arg_start)
                        .ok_or_else(|| "自定义 CSS image-set() 内 url() 未闭合".to_string())?;
                    let candidate = extract_css_url_argument(&body[arg_start..arg_close])?;
                    if !is_safe_custom_css_asset_url_for_origins(&candidate, allowed_origins) {
                        return Err(
                            "自定义 CSS image-set() 仅允许引用安全的本地或光栅图片资源".to_string()
                        );
                    }
                    has_valid_image = true;
                    i = arg_close + 1;
                    continue;
                }
            }
        }

        // 3. Bare string URL `"..."` inside `image-set("..." 1x)`
        if bytes[i] == b'"' {
            let mut end = i + 1;
            let mut closed = false;
            while end < len {
                if bytes[end] == b'\\' {
                    end += 2;
                    continue;
                }
                if bytes[end] == b'"' {
                    closed = true;
                    break;
                }
                end += 1;
            }
            if !closed {
                return Err("自定义 CSS image-set() 内字符串未闭合".to_string());
            }
            let candidate = unescape_normalized_css_quoted(&body[i + 1..end]);
            if !is_safe_custom_css_asset_url_for_origins(&candidate, allowed_origins) {
                return Err(
                    "自定义 CSS image-set() 仅允许引用安全的 /uploads/、idb://、blob: 或光栅 data:image/ 资源"
                        .to_string(),
                );
            }
            has_valid_image = true;
            i = end + 1;
            continue;
        }

        let ch_len = body[i..].chars().next().map(char::len_utf8).unwrap_or(1);
        i += ch_len;
    }

    if !has_valid_image {
        return Err("自定义 CSS image-set() 未包含有效的安全图片地址".to_string());
    }
    Ok(())
}
