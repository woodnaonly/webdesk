use std::net::{IpAddr, Ipv6Addr, SocketAddr};

use axum::http::HeaderMap;

use crate::config::{AppConfig, IpNet};

fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map(IpAddr::V4)
            .unwrap_or(IpAddr::V6(v6)),
        IpAddr::V4(v4) => IpAddr::V4(v4),
    }
}

/// Normalize a client IP string into a rate-limiter bucket key:
/// - IPv4 addresses (including IPv6-mapped IPv4 `::ffff:a.b.c.d`) are returned verbatim (`a.b.c.d`).
/// - Loopback/unspecified IPv6 (`::1`, `::`) are returned canonically without `/64` collapsing.
/// - Non-loopback IPv6 addresses are masked to their `/64` subnet prefix (`xxxx:xxxx:xxxx:xxxx::/64`)
///   so rotating `/128` interface identifiers within a single `/64` allocation cannot bypass IP rate limits.
pub fn normalize_rate_limit_ip(raw_ip: &str) -> String {
    let trimmed = raw_ip.trim();
    if trimmed.is_empty() {
        return "local".to_string();
    }

    let parsed = trimmed
        .parse::<IpAddr>()
        .or_else(|_| trimmed.trim_matches(['[', ']']).parse::<IpAddr>())
        .or_else(|_| trimmed.parse::<SocketAddr>().map(|sa| sa.ip()))
        .ok()
        .map(normalize_ip);

    match parsed {
        Some(IpAddr::V4(v4)) => v4.to_string(),
        Some(IpAddr::V6(v6)) => {
            if v6.is_loopback() || v6.is_unspecified() {
                v6.to_string()
            } else {
                let prefix_bits = u128::from(v6) & (u128::MAX << 64);
                let subnet = Ipv6Addr::from(prefix_bits);
                format!("{subnet}/64")
            }
        }
        None => trimmed.to_string(),
    }
}

fn parse_header_ip(raw: &str) -> Option<IpAddr> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    trimmed
        .parse::<IpAddr>()
        .or_else(|_| trimmed.trim_matches(['[', ']']).parse::<IpAddr>())
        .or_else(|_| trimmed.parse::<SocketAddr>().map(|sa| sa.ip()))
        .ok()
        .map(normalize_ip)
}

pub fn is_in_trusted_proxies(ip: IpAddr, trusted_proxies: &[IpNet]) -> bool {
    trusted_proxies.iter().any(|net| net.contains(ip))
}

/// Extract real client IP with trusted reverse-proxy support.
///
/// ONLY when `config.trust_proxy_headers` is `true` AND the direct TCP `SocketAddr.ip()`
/// matches `config.trusted_proxies` (IP or CIDR), inspects `X-Forwarded-For` (right-to-left,
/// first valid IP not in `trusted_proxies`) and then `X-Real-IP`, otherwise falls back to TCP `SocketAddr.ip()`.
pub fn extract_client_ip(
    headers: &HeaderMap,
    addr: Option<SocketAddr>,
    config: &AppConfig,
) -> String {
    let can_trust_headers = config.trust_proxy_headers
        && addr.is_some_and(|sa| is_in_trusted_proxies(sa.ip(), &config.trusted_proxies));

    if can_trust_headers {
        let xff_values: Vec<&axum::http::HeaderValue> =
            headers.get_all("x-forwarded-for").iter().collect();
        for val in xff_values.into_iter().rev() {
            if let Ok(raw) = val.to_str() {
                for part in raw.split(',').rev() {
                    if let Some(ip) = parse_header_ip(part) {
                        if !is_in_trusted_proxies(ip, &config.trusted_proxies) {
                            return ip.to_string();
                        }
                    }
                }
            }
        }

        if let Some(real_ip) = headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(parse_header_ip)
        {
            if !is_in_trusted_proxies(real_ip, &config.trusted_proxies) {
                return real_ip.to_string();
            }
        }
    }

    addr.map(|sa| normalize_ip(sa.ip()).to_string())
        .unwrap_or_else(|| "local".to_string())
}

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

    #[test]
    fn extract_client_ip_respects_trusted_proxies_and_prevents_xff_spoofing() {
        use crate::config::parse_trusted_proxies;
        use axum::http::HeaderValue;

        let default_cfg = AppConfig::default(); // trust_proxy_headers=false, trusted=[127.0.0.1/32, ::1/128]
        let local_proxy: SocketAddr = "127.0.0.1:43210".parse().unwrap();
        let untrusted_peer: SocketAddr = "203.0.113.50:54321".parse().unwrap();

        let mut spoof_headers = HeaderMap::new();
        spoof_headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.1.1.1, 8.8.8.8"),
        );
        spoof_headers.insert("x-real-ip", HeaderValue::from_static("9.9.9.9"));

        // 1. Default config (`trust_proxy_headers = false`): XFF/X-Real-IP MUST be ignored even from 127.0.0.1!
        assert_eq!(
            extract_client_ip(&spoof_headers, Some(untrusted_peer), &default_cfg),
            "203.0.113.50"
        );
        assert_eq!(
            extract_client_ip(&spoof_headers, Some(local_proxy), &default_cfg),
            "127.0.0.1"
        );

        // 2. `trust_proxy_headers = true`, untrusted external TCP peer spoofing XFF -> STILL ignored!
        let enabled_default_cfg = AppConfig {
            trust_proxy_headers: true,
            ..AppConfig::default()
        };
        assert_eq!(
            extract_client_ip(&spoof_headers, Some(untrusted_peer), &enabled_default_cfg),
            "203.0.113.50"
        );

        // 3. `trust_proxy_headers = true` + trusted local reverse proxy (127.0.0.1) -> picks rightmost non-trusted IP
        let mut proxy_headers = HeaderMap::new();
        proxy_headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("1.2.3.4, 198.51.100.77, 127.0.0.1"),
        );
        assert_eq!(
            extract_client_ip(&proxy_headers, Some(local_proxy), &enabled_default_cfg),
            "198.51.100.77"
        );

        // 4. Multi-tier CIDR trusted proxies (`127.0.0.1/32, ::1/128, 172.16.0.0/12`) + IPv6-mapped IPv4 + X-Real-IP fallback
        let custom_cfg = AppConfig {
            trust_proxy_headers: true,
            trusted_proxies: parse_trusted_proxies(Some("127.0.0.1/32, ::1/128, 172.16.0.0/12")),
            ..AppConfig::default()
        };
        let mut multi_hop = HeaderMap::new();
        multi_hop.insert(
            "x-forwarded-for",
            HeaderValue::from_static("9.9.9.9, 203.0.113.88, 172.18.0.2"),
        );
        assert_eq!(
            extract_client_ip(&multi_hop, Some(local_proxy), &custom_cfg),
            "203.0.113.88"
        );

        let mut real_ip_only = HeaderMap::new();
        real_ip_only.insert("x-real-ip", HeaderValue::from_static("198.51.100.99"));
        let docker_peer: SocketAddr = "172.18.0.5:38000".parse().unwrap();
        let mapped_docker_peer: SocketAddr = "[::ffff:172.20.1.9]:38000".parse().unwrap();
        assert_eq!(
            extract_client_ip(&real_ip_only, Some(docker_peer), &custom_cfg),
            "198.51.100.99"
        );
        assert_eq!(
            extract_client_ip(&real_ip_only, Some(mapped_docker_peer), &custom_cfg),
            "198.51.100.99"
        );
    }

    #[test]
    fn normalize_rate_limit_ip_collapses_non_loopback_ipv6_to_64_subnet() {
        // IPv4 & IPv6-mapped IPv4 stay exact /32
        assert_eq!(normalize_rate_limit_ip("203.0.113.42"), "203.0.113.42");
        assert_eq!(
            normalize_rate_limit_ip("::ffff:203.0.113.42"),
            "203.0.113.42"
        );

        // Loopback IPv6 stays exact
        assert_eq!(normalize_rate_limit_ip("::1"), "::1");
        assert_eq!(normalize_rate_limit_ip("[::1]:8080"), "::1");

        // Distinct /128 addresses within the same /64 collapse to identical canonical /64 key
        let k1 = normalize_rate_limit_ip("2001:db8:abcd:0012::1");
        let k2 = normalize_rate_limit_ip("2001:0db8:ABCD:12:ffff:1234:5678:9abc");
        assert_eq!(k1, "2001:db8:abcd:12::/64");
        assert_eq!(k1, k2);

        // Different /64 subnet gets distinct key
        let k3 = normalize_rate_limit_ip("2001:db8:abcd:13::1");
        assert_eq!(k3, "2001:db8:abcd:13::/64");
        assert_ne!(k1, k3);
    }
}
