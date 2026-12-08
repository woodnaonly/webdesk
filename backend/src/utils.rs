/// Detect whether `s` contains CJK Unified Ideographs (including Extension A & Compatibility)
/// or Japanese Hiragana/Katakana characters.
pub fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        let u = c as u32;
        (0x4E00..=0x9FFF).contains(&u)
            || (0x3400..=0x4DBF).contains(&u)
            || (0xF900..=0xFAFF).contains(&u)
            || (0x3040..=0x30FF).contains(&u)
    })
}

/// Percent-encode a URI component using `url::form_urlencoded::byte_serialize`,
/// normalizing space (`+` in `application/x-www-form-urlencoded`) to `%20` so it is
/// safe in both query strings and URL path/fragment segments.
pub fn encode_uri_component(input: &str) -> String {
    url::form_urlencoded::byte_serialize(input.as_bytes())
        .map(|chunk| if chunk == "+" { "%20" } else { chunk })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_cjk_and_kana_ranges() {
        assert!(contains_cjk("杭州"));
        assert!(contains_cjk("Hello 世界"));
        assert!(contains_cjk("こんにちは"));
        assert!(contains_cjk("㐀")); // Extension A (U+3400)
        assert!(!contains_cjk("Hello, WebDesk 2026!"));
        assert!(!contains_cjk(""));
    }

    #[test]
    fn encodes_uri_components_safely() {
        assert_eq!(encode_uri_component("hello world"), "hello%20world");
        assert_eq!(encode_uri_component("a+b=c&d"), "a%2Bb%3Dc%26d");
        assert_eq!(encode_uri_component("杭州"), "%E6%9D%AD%E5%B7%9E");
        assert_eq!(encode_uri_component("100%_test"), "100%25_test");
    }
}
