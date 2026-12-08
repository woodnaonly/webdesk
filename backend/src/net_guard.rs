use std::{
    error::Error as StdError,
    fmt,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use url::Url;

use crate::error::{AppError, AppResult};

#[derive(Debug)]
pub enum SafeDnsError {
    DisallowedHost(String),
    DisallowedIp(IpAddr),
    LookupFailed(String),
}

impl fmt::Display for SafeDnsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SafeDnsError::DisallowedHost(h) => write!(f, "disallowed target host: {h}"),
            SafeDnsError::DisallowedIp(ip) => write!(f, "disallowed non-public IP: {ip}"),
            SafeDnsError::LookupFailed(msg) => write!(f, "DNS resolution failed: {msg}"),
        }
    }
}

impl StdError for SafeDnsError {}

#[derive(Debug)]
pub struct SsrfRedirectBlocked(pub String);

impl fmt::Display for SsrfRedirectBlocked {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "blocked redirect: {}", self.0)
    }
}

impl StdError for SsrfRedirectBlocked {}

/// Inspect a `reqwest::Error` error chain to detect SSRF / DNS security blocks (fail-closed).
pub fn classify_ssrf_or_dns_error(err: &reqwest::Error) -> Option<AppError> {
    let mut current: Option<&(dyn StdError + 'static)> = Some(err);
    while let Some(source) = current {
        if let Some(dns_err) = source.downcast_ref::<SafeDnsError>() {
            return match dns_err {
                SafeDnsError::DisallowedHost(_) | SafeDnsError::DisallowedIp(_) => {
                    Some(AppError::BadRequest("禁止访问内网或本地地址".to_string()))
                }
                SafeDnsError::LookupFailed(_) => {
                    Some(AppError::BadRequest("无法解析目标域名".to_string()))
                }
            };
        }
        if source.downcast_ref::<SsrfRedirectBlocked>().is_some() {
            return Some(AppError::BadRequest(
                "禁止重定向至内网或非法地址".to_string(),
            ));
        }
        current = source.source();
    }
    None
}

/// Unified SSRF-safe DNS resolver for `reqwest::Client`.
/// Resolves hostnames and validates **every** returned `IpAddr` at connection time,
/// eliminating TOCTOU DNS rebinding attacks.
#[derive(Debug, Clone)]
pub struct SafeDnsResolver {
    pub allow_loopback: bool,
}

impl Resolve for SafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().trim_matches(['[', ']']).to_string();
        let allow_loopback = self.allow_loopback;

        Box::pin(async move {
            let host_lower = host.to_ascii_lowercase();

            if host_lower.ends_with(".local")
                || host_lower.ends_with(".internal")
                || host_lower == "metadata.google.internal"
            {
                return Err(Box::new(SafeDnsError::DisallowedHost(host))
                    as Box<dyn StdError + Send + Sync>);
            }

            if !allow_loopback
                && (host_lower == "localhost" || host_lower.ends_with(".localhost"))
            {
                return Err(Box::new(SafeDnsError::DisallowedHost(host))
                    as Box<dyn StdError + Send + Sync>);
            }

            let lookup = tokio::time::timeout(
                Duration::from_secs(5),
                tokio::net::lookup_host((host.as_str(), 0)),
            )
            .await
            .map_err(|_| {
                Box::new(SafeDnsError::LookupFailed(format!(
                    "DNS lookup timed out for {host}"
                ))) as Box<dyn StdError + Send + Sync>
            })?
            .map_err(|e| {
                Box::new(SafeDnsError::LookupFailed(format!(
                    "DNS lookup failed for {host}: {e}"
                ))) as Box<dyn StdError + Send + Sync>
            })?;

            let addrs: Vec<SocketAddr> = lookup.collect();
            if addrs.is_empty() {
                return Err(Box::new(SafeDnsError::LookupFailed(format!(
                    "DNS returned no addresses for {host}"
                ))) as Box<dyn StdError + Send + Sync>);
            }

            for addr in &addrs {
                if is_disallowed_ip_with_policy(addr.ip(), allow_loopback) {
                    return Err(Box::new(SafeDnsError::DisallowedIp(addr.ip()))
                        as Box<dyn StdError + Send + Sync>);
                }
            }

            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

/// Validate a URL statically before sending an outbound HTTP(S) request.
pub fn validate_public_http_url(url: &Url) -> AppResult<()> {
    validate_http_url_with_policy(url, false)
}

pub fn validate_http_url_with_policy(url: &Url, allow_loopback: bool) -> AppResult<()> {
    match url.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "仅支持 http:// 或 https:// 协议".to_string(),
            ))
        }
    }

    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少主机名".to_string()))?;
    let host_lower = host.trim_matches(['[', ']']).to_ascii_lowercase();

    if host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower == "metadata.google.internal"
    {
        return Err(AppError::BadRequest(
            "禁止访问内网或本地地址".to_string(),
        ));
    }

    if !allow_loopback && (host_lower == "localhost" || host_lower.ends_with(".localhost")) {
        return Err(AppError::BadRequest(
            "禁止访问内网或本地地址".to_string(),
        ));
    }

    if let Ok(ip) = host_lower.parse::<IpAddr>() {
        if is_disallowed_ip_with_policy(ip, allow_loopback) {
            return Err(AppError::BadRequest(
                "禁止访问内网或本地地址".to_string(),
            ));
        }
    }

    Ok(())
}

pub fn is_disallowed_ip(ip: IpAddr) -> bool {
    is_disallowed_ip_with_policy(ip, false)
}

pub fn is_disallowed_ip_with_policy(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_disallowed_ipv4(v4, allow_loopback),
        IpAddr::V6(v6) => is_disallowed_ipv6(v6, allow_loopback),
    }
}

fn is_disallowed_ipv4(ip: Ipv4Addr, allow_loopback: bool) -> bool {
    if ip.is_loopback() {
        return !allow_loopback;
    }

    let [a, b, c, _] = ip.octets();
    ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || ip.is_multicast()
        || ip.is_documentation()
        // Shared Address Space (CGNAT) 100.64.0.0/10
        || (a == 100 && (64..=127).contains(&b))
        // Current network 0.0.0.0/8
        || a == 0
        // IETF Protocol Assignments 192.0.0.0/24
        || (a == 192 && b == 0 && c == 0)
        // Benchmarking 198.18.0.0/15
        || (a == 198 && (b == 18 || b == 19))
        // Reserved for future use 240.0.0.0/4
        || a >= 240
}

fn is_disallowed_ipv6(ip: Ipv6Addr, allow_loopback: bool) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_disallowed_ipv4(v4, allow_loopback);
    }

    if ip.is_loopback() {
        return !allow_loopback;
    }

    let segs = ip.segments();
    // IPv4-compatible IPv6 addresses (::w.x.y.z, excluding :: and ::1 already handled)
    if segs[0..6] == [0, 0, 0, 0, 0, 0] && !ip.is_unspecified() {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_disallowed_ipv4(v4, allow_loopback);
    }

    let seg0 = segs[0];
    let seg1 = segs[1];
    ip.is_unspecified()
        || ip.is_multicast()
        // Unique Local Address fc00::/7
        || (seg0 & 0xfe00) == 0xfc00
        // Link-Local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
        // Documentation 2001:db8::/32
        || (seg0 == 0x2001 && seg1 == 0x0db8)
        // Teredo 2001:0000::/32 & 6to4 2002::/16 (can embed private IPv4)
        || (seg0 == 0x2001 && seg1 == 0x0000)
        || seg0 == 0x2002
}

fn safe_redirect_policy(max_hops: usize) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() >= max_hops {
            return attempt.error(SsrfRedirectBlocked("too many redirects".to_string()));
        }
        let target = attempt.url();
        if let Err(err) = validate_public_http_url(target) {
            return attempt.error(SsrfRedirectBlocked(err.to_string()));
        }
        attempt.follow()
    })
}

/// Build the shared outbound HTTP client for public APIs (Bing, Weather, Suggest, Translate).
pub fn build_general_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .dns_resolver(Arc::new(SafeDnsResolver {
            allow_loopback: false,
        }))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .redirect(safe_redirect_policy(3))
        .user_agent("WebDesk/0.1 (+https://webdesk.local)")
        .build()
        .expect("build general safe reqwest client")
}

/// Build the shared outbound HTTP client for `/directory/fetch-icon`.
pub fn build_icon_http_client(timeout_secs: u64) -> reqwest::Client {
    reqwest::Client::builder()
        .dns_resolver(Arc::new(SafeDnsResolver {
            allow_loopback: false,
        }))
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(safe_redirect_policy(3))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .expect("build icon safe reqwest client")
}

/// Build the shared outbound HTTP client for `/ai/chat` (no automatic redirects, 15s connect timeout).
pub fn build_ai_http_client(allow_loopback: bool) -> reqwest::Client {
    reqwest::Client::builder()
        .dns_resolver(Arc::new(SafeDnsResolver { allow_loopback }))
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("WebDesk/0.1 (+https://webdesk.local)")
        .build()
        .expect("build AI safe reqwest client")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ip_policy_blocks_all_non_public_ranges() {
        for blocked in [
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "100.127.255.254",
            "0.0.0.0",
            "224.0.0.1",
            "240.0.0.1",
            "::1",
            "::",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(
                is_disallowed_ip_with_policy(ip, false),
                "expected {blocked} to be disallowed when allow_loopback=false"
            );
        }

        // Public IPs allowed
        for public_ip in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
            let ip: IpAddr = public_ip.parse().unwrap();
            assert!(!is_disallowed_ip_with_policy(ip, false));
        }

        // Loopback allowed ONLY when allow_loopback=true; RFC1918/metadata STILL blocked
        assert!(!is_disallowed_ip_with_policy("127.0.0.1".parse().unwrap(), true));
        assert!(!is_disallowed_ip_with_policy("::1".parse().unwrap(), true));
        assert!(is_disallowed_ip_with_policy("169.254.169.254".parse().unwrap(), true));
        assert!(is_disallowed_ip_with_policy("192.168.1.1".parse().unwrap(), true));
    }
}
