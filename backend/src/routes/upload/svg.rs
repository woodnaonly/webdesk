use std::sync::OnceLock;

use regex::Regex;

use crate::{
    error::{AppError, AppResult},
    models::validators::css::normalize_css_for_security_scan,
};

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
            r#"(?is)(@\s*(?:import|charset|namespace)\b|(?:-(?:webkit|moz|o|ms)-)?image-set\s*\(|expression\s*\(|-moz-binding\s*:|behavior\s*:|javascript\s*:|vbscript\s*:)"#,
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

fn contains_dangerous_svg_css_normalized(candidate: &str) -> bool {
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
    false
}

/// Strictly validate SVG `<style>` blocks and `style` attributes by decoding XML entities,
/// stripping CSS comments and normalizing CSS hex/backslash escapes via `validators::css`,
/// then rejecting `@import`, `image-set()`, expressions, dangerous schemes, and any external `url()`.
fn contains_dangerous_svg_css(raw_css: &str) -> bool {
    if contains_dangerous_svg_value(raw_css) {
        return true;
    }
    let pass1 = decode_xml_entities_for_scan(raw_css);
    let pass2 = decode_xml_entities_for_scan(&pass1);
    for candidate in [raw_css, &pass1, &pass2] {
        let Ok(normalized) = normalize_css_for_security_scan(candidate) else {
            return true;
        };
        if contains_dangerous_svg_css_normalized(&normalized) {
            return true;
        }
    }
    false
}

fn contains_dangerous_svg_value(val: &str) -> bool {
    let pass1 = decode_xml_entities_for_scan(val);
    let pass2 = decode_xml_entities_for_scan(&pass1);
    for candidate in [val, &pass1, &pass2] {
        if contains_dangerous_svg_css_normalized(candidate) {
            return true;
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
    let mut style_buffer = String::new();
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
            if in_style_element {
                style_buffer.push_str(text_chunk);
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
                if contains_dangerous_svg_css(&style_buffer) {
                    return Err(AppError::UnprocessableEntity(
                        "SVG <style> 内容包含不安全的外部引用或脚本".to_string(),
                    ));
                }
                style_buffer.clear();
                in_style_element = false;
            }
            continue;
        }

        // Opening or self-closing tag `<name ...>`
        if in_style_element {
            return Err(AppError::UnprocessableEntity(
                "SVG <style> 标签内禁止嵌套任何子元素".to_string(),
            ));
        }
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
                if b[i] == b'<' {
                    return Err(AppError::UnprocessableEntity(
                        "SVG 文件属性值不能包含未转义的 '<' 字符".to_string(),
                    ));
                }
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

            // 4. Strictly validate `style` attributes with CSS comment/escape normalization
            if attr_local_lower == "style" {
                if contains_dangerous_svg_css(raw_val) {
                    return Err(AppError::UnprocessableEntity(
                        "SVG style 属性包含不安全的 CSS 规则或外部资源引用".to_string(),
                    ));
                }
                continue;
            }

            // 5. Reject dangerous scripts, CSS expressions, or external `url(...)` in any attribute value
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
                style_buffer.clear();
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
