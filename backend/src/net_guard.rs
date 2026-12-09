use std::{
    error::Error as StdError,
    fmt,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, OnceLock},
    time::Duration,
};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use tokio::sync::Semaphore;
use url::Url;

use crate::error::{AppError, AppResult};

const MAX_CONCURRENT_DNS_LOOKUPS: usize = 32;

fn dns_lookup_semaphore() -> &'static Arc<Semaphore> {
    static SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(Semaphore::new(MAX_CONCURRENT_DNS_LOOKUPS)))
}

/// Default byte cap (512 KB) for external upstream API responses.
pub const DEFAULT_UPSTREAM_MAX_BYTES: usize = 512 * 1024;
const WEBDESK_USER_AGENT: &str = concat!(
    "WebDesk/",
    env!("CARGO_PKG_VERSION"),
    " (+https://webdesk.local)"
);

/// Stream a `reqwest::Response` body into memory with a strict byte ceiling (`max_bytes`).
/// Rejects immediately if `Content-Length` exceeds `max_bytes` or if streamed chunks overflow.
pub async fn read_bytes_capped(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> AppResult<Vec<u8>> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err(AppError::BadGateway(format!(
                "Upstream response Content-Length {len} exceeds {max_bytes} byte limit"
            )));
        }
    }

    let cap_hint = resp
        .content_length()
        .map(|l| (l as usize).min(max_bytes).min(64 * 1024))
        .unwrap_or(0);
    let mut buf = Vec::with_capacity(cap_hint);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::BadGateway(format!("Upstream response read error: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AppError::BadGateway(format!(
                "Upstream response body exceeded {max_bytes} byte limit"
            )));
        }
        buf.extend_from_slice(&chunk);
    }

    Ok(buf)
}

/// Read and deserialize a JSON response from an external upstream with a strict byte ceiling.
pub async fn read_json_capped<T: serde::de::DeserializeOwned>(
    resp: reqwest::Response,
    max_bytes: usize,
) -> AppResult<T> {
    let bytes = read_bytes_capped(resp, max_bytes).await?;
    serde_json::from_slice(&bytes)
        .map_err(|e| AppError::BadGateway(format!("Upstream response JSON parse error: {e}")))
}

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

/// DNS / IP security policy for [`SafeDnsResolver`].
#[derive(Debug, Clone)]
pub enum DnsPolicy {
    /// Public internet hosts only (blocks loopback, RFC1918, ULA, link-local, cloud metadata, etc.).
    PublicOnly,
    /// Public hosts + loopback + explicitly admin-allowlisted local/LAN hostnames or IPs
    /// (still blocks link-local, cloud metadata, unspecified, broadcast, multicast, NAT64, etc.).
    AllowLocal { allowed_hosts: Vec<String> },
    /// Admin-configured internal/container upstream service (e.g. `DAILY_HOT_API_URL`):
    /// allows public, loopback, and private/container networks (RFC1918 / ULA / CGNAT / Docker DNS),
    /// while STILL blocking link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`),
    /// unspecified (`0.0.0.0`, `::`), broadcast, multicast, and NAT64 translation prefixes.
    AllowPrivateService,
}

pub fn normalize_host_for_policy(host: &str) -> String {
    host.trim()
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

pub fn is_metadata_hostname(host_lower: &str) -> bool {
    matches!(
        host_lower,
        "metadata.google.internal" | "metadata.goog" | "metadata" | "instance-data"
    ) || host_lower.ends_with(".metadata.google.internal")
}

/// Unified SSRF-safe DNS resolver for `reqwest::Client`.
/// Resolves hostnames and validates **every** returned `IpAddr` at connection time,
/// eliminating TOCTOU DNS rebinding attacks.
#[derive(Debug, Clone)]
pub struct SafeDnsResolver {
    pub policy: DnsPolicy,
}

impl SafeDnsResolver {
    pub fn public_only() -> Self {
        Self {
            policy: DnsPolicy::PublicOnly,
        }
    }

    pub fn allow_local(allowed_hosts: Vec<String>) -> Self {
        Self {
            policy: DnsPolicy::AllowLocal {
                allowed_hosts: allowed_hosts
                    .into_iter()
                    .map(|h| normalize_host_for_policy(&h))
                    .filter(|h| !h.is_empty())
                    .collect(),
            },
        }
    }

    pub fn allow_private_service() -> Self {
        Self {
            policy: DnsPolicy::AllowPrivateService,
        }
    }
}

impl Resolve for SafeDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().trim_matches(['[', ']']).to_string();
        let policy = self.policy.clone();

        Box::pin(async move {
            let host_lower = normalize_host_for_policy(&host);

            if host_lower.is_empty() || is_metadata_hostname(&host_lower) {
                return Err(
                    Box::new(SafeDnsError::DisallowedHost(host)) as Box<dyn StdError + Send + Sync>
                );
            }

            let host_explicitly_allowed = match &policy {
                DnsPolicy::AllowLocal { allowed_hosts } => {
                    allowed_hosts.iter().any(|h| h == &host_lower)
                }
                _ => false,
            };

            match &policy {
                DnsPolicy::PublicOnly => {
                    if host_lower.ends_with(".local")
                        || host_lower.ends_with(".internal")
                        || host_lower == "localhost"
                        || host_lower.ends_with(".localhost")
                    {
                        return Err(Box::new(SafeDnsError::DisallowedHost(host))
                            as Box<dyn StdError + Send + Sync>);
                    }
                }
                DnsPolicy::AllowLocal { .. } => {
                    if !host_explicitly_allowed
                        && (host_lower.ends_with(".local") || host_lower.ends_with(".internal"))
                    {
                        return Err(Box::new(SafeDnsError::DisallowedHost(host))
                            as Box<dyn StdError + Send + Sync>);
                    }
                }
                DnsPolicy::AllowPrivateService => {
                    // Admin-configured container/LAN services may use Docker DNS names (e.g. `dailyhot`, `host.docker.internal`).
                }
            }

            let _dns_permit = tokio::time::timeout(
                Duration::from_secs(3),
                Arc::clone(dns_lookup_semaphore()).acquire_owned(),
            )
            .await
            .map_err(|_| {
                Box::new(SafeDnsError::LookupFailed(format!(
                    "DNS concurrency budget exhausted for {host}"
                ))) as Box<dyn StdError + Send + Sync>
            })?
            .map_err(|_| {
                Box::new(SafeDnsError::LookupFailed(format!(
                    "DNS semaphore closed for {host}"
                ))) as Box<dyn StdError + Send + Sync>
            })?;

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
                let disallowed = match &policy {
                    DnsPolicy::PublicOnly => is_disallowed_ip_with_policy(addr.ip(), false),
                    DnsPolicy::AllowLocal { .. } => {
                        if host_explicitly_allowed {
                            is_always_disallowed_ip(addr.ip())
                        } else {
                            is_disallowed_ip_with_policy(addr.ip(), true)
                        }
                    }
                    DnsPolicy::AllowPrivateService => is_always_disallowed_ip(addr.ip()),
                };
                if disallowed {
                    return Err(Box::new(SafeDnsError::DisallowedIp(addr.ip()))
                        as Box<dyn StdError + Send + Sync>);
                }
            }

            let iter: Addrs = Box::new(addrs.into_iter());
            Ok(iter)
        })
    }
}

pub fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        }
    }
}

pub fn is_loopback_url_target(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host_lower = host
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return true;
    }
    host_lower
        .parse::<IpAddr>()
        .map(is_loopback_ip)
        .unwrap_or(false)
}

/// Validate a URL statically before sending an outbound HTTP(S) request.
pub fn validate_public_http_url(url: &Url) -> AppResult<()> {
    validate_http_url_with_policy(url, false)
}

pub fn validate_http_url_with_policy(url: &Url, allow_loopback: bool) -> AppResult<()> {
    validate_http_url_internal(url, allow_loopback, false)
}

/// Validate an administrator-configured upstream service URL (such as `DAILY_HOT_API_URL`),
/// allowing public, loopback (when `allow_loopback = true`), and private/container networks
/// (Docker bridge / RFC1918 / ULA / CGNAT) on explicit custom service ports (e.g. `:6688`),
/// while STILL rejecting link-local / cloud metadata addresses (`169.254.169.254`, `fe80::/10`,
/// `metadata.google.internal`), unspecified (`0.0.0.0`, `::`), multicast, broadcast, and credentials.
pub fn validate_admin_configured_service_url(url: &Url, allow_loopback: bool) -> AppResult<()> {
    match url.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "仅支持 http:// 或 https:// 协议".to_string(),
            ))
        }
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::BadRequest(
            "URL 禁止包含用户名或密码凭据".to_string(),
        ));
    }

    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少主机名".to_string()))?;
    let host_lower = normalize_host_for_policy(host);
    if host_lower.is_empty() {
        return Err(AppError::BadRequest("URL 缺少主机名".to_string()));
    }

    if is_metadata_hostname(&host_lower) {
        return Err(AppError::BadRequest(
            "禁止访问云元数据或链路本地地址".to_string(),
        ));
    }

    let is_loopback_name = host_lower == "localhost" || host_lower.ends_with(".localhost");
    if !allow_loopback && is_loopback_name {
        return Err(AppError::BadRequest("禁止访问内网或本地地址".to_string()));
    }

    if let Ok(ip) = host_lower.parse::<IpAddr>() {
        if is_always_disallowed_ip(ip) || (!allow_loopback && is_loopback_ip(ip)) {
            return Err(AppError::BadRequest(
                "禁止访问云元数据或链路本地地址".to_string(),
            ));
        }
    }

    Ok(())
}

/// Validate a local or admin-allowlisted AI endpoint URL (loopback or in `allowed_hosts`).
/// Allows both `http://` and `https://` and custom ports (port allowlisting is enforced by caller),
/// while rejecting credentials, cloud metadata hosts, link-local, and always-disallowed IP ranges.
pub fn validate_ai_local_http_url(url: &Url, allowed_hosts: &[String]) -> AppResult<()> {
    match url.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "仅支持 http:// 或 https:// 协议".to_string(),
            ))
        }
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::BadRequest(
            "URL 禁止包含用户名或密码凭据".to_string(),
        ));
    }

    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少主机名".to_string()))?;
    let host_lower = normalize_host_for_policy(host);
    if host_lower.is_empty() {
        return Err(AppError::BadRequest("URL 缺少主机名".to_string()));
    }

    if is_metadata_hostname(&host_lower) {
        return Err(AppError::BadRequest(
            "禁止访问云元数据或链路本地地址".to_string(),
        ));
    }

    let explicitly_allowed = allowed_hosts
        .iter()
        .any(|h| normalize_host_for_policy(h) == host_lower);
    let is_loopback = is_loopback_url_target(url);
    if !is_loopback && !explicitly_allowed {
        return Err(AppError::BadRequest("禁止访问内网或本地地址".to_string()));
    }

    if let Ok(ip) = host_lower.parse::<IpAddr>() {
        if is_always_disallowed_ip(ip) {
            return Err(AppError::BadRequest(
                "禁止访问云元数据或链路本地地址".to_string(),
            ));
        }
    }

    Ok(())
}

fn validate_http_url_internal(
    url: &Url,
    allow_loopback: bool,
    allow_public_custom_port: bool,
) -> AppResult<()> {
    match url.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "仅支持 http:// 或 https:// 协议".to_string(),
            ))
        }
    }

    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::BadRequest(
            "URL 禁止包含用户名或密码凭据".to_string(),
        ));
    }

    let host = url
        .host_str()
        .ok_or_else(|| AppError::BadRequest("URL 缺少主机名".to_string()))?;
    let host_lower = host
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if host_lower.is_empty() {
        return Err(AppError::BadRequest("URL 缺少主机名".to_string()));
    }

    if host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || is_metadata_hostname(&host_lower)
    {
        return Err(AppError::BadRequest("禁止访问内网或本地地址".to_string()));
    }

    let is_loopback_name = host_lower == "localhost" || host_lower.ends_with(".localhost");
    if !allow_loopback && is_loopback_name {
        return Err(AppError::BadRequest("禁止访问内网或本地地址".to_string()));
    }

    let mut is_loopback_addr = false;
    if let Ok(ip) = host_lower.parse::<IpAddr>() {
        if is_disallowed_ip_with_policy(ip, allow_loopback) {
            return Err(AppError::BadRequest("禁止访问内网或本地地址".to_string()));
        }
        is_loopback_addr = is_loopback_ip(ip);
    }

    let target_is_loopback = is_loopback_name || is_loopback_addr;
    let can_use_custom_port =
        (allow_loopback && target_is_loopback) || (allow_public_custom_port && !target_is_loopback);

    if !can_use_custom_port && !matches!(url.port_or_known_default(), Some(80 | 443)) {
        return Err(AppError::BadRequest(
            "仅允许访问标准 HTTP/HTTPS 端口（80 或 443）".to_string(),
        ));
    }

    Ok(())
}

/// Returns `true` for IP addresses that are ALWAYS forbidden even for admin-configured
/// internal/container services (link-local / cloud metadata `169.254.0.0/16` & `fe80::/10`,
/// unspecified `0.0.0.0` / `::`, broadcast, multicast, reserved `0/8` & `240/4`, NAT64, discard).
pub fn is_always_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_always_disallowed_ipv4(v4),
        IpAddr::V6(v6) => is_always_disallowed_ipv6(v6),
    }
}

fn is_always_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let [a, ..] = ip.octets();
    ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_unspecified()
        || ip.is_multicast()
        || a == 0
        || a >= 240
}

fn is_always_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_always_disallowed_ipv4(v4);
    }

    let segs = ip.segments();
    if segs[0..6] == [0, 0, 0, 0, 0, 0] && !ip.is_unspecified() && !ip.is_loopback() {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_always_disallowed_ipv4(v4);
    }

    let seg0 = segs[0];
    let seg1 = segs[1];
    ip.is_unspecified()
        || ip.is_multicast()
        // Link-Local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
        // Deprecated Site-Local fec0::/10
        || (seg0 & 0xffc0) == 0xfec0
        // Teredo 2001:0000::/32 & 6to4 2002::/16
        || (seg0 == 0x2001 && seg1 == 0x0000)
        || seg0 == 0x2002
        // NAT64 Well-Known Prefix 64:ff9b::/96 & Local-Use 64:ff9b:1::/48
        || (seg0 == 0x0064 && seg1 == 0xff9b && segs[2..6] == [0, 0, 0, 0])
        || (seg0 == 0x0064 && seg1 == 0xff9b && segs[2] == 0x0001)
        // Discard-Only Prefix 100::/64
        || (seg0 == 0x0100 && segs[1..4] == [0, 0, 0])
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
        // Deprecated Site-Local fec0::/10 (RFC 3879)
        || (seg0 & 0xffc0) == 0xfec0
        // Documentation 2001:db8::/32
        || (seg0 == 0x2001 && seg1 == 0x0db8)
        // Benchmarking 2001:2::/48 (RFC 5180)
        || (seg0 == 0x2001 && seg1 == 0x0002 && segs[2] == 0x0000)
        // Teredo 2001:0000::/32 & 6to4 2002::/16 (can embed private IPv4)
        || (seg0 == 0x2001 && seg1 == 0x0000)
        || seg0 == 0x2002
        // NAT64 Well-Known Prefix 64:ff9b::/96 (RFC 6052) & Local-Use 64:ff9b:1::/48 (RFC 8215)
        || (seg0 == 0x0064 && seg1 == 0xff9b && segs[2..6] == [0, 0, 0, 0])
        || (seg0 == 0x0064 && seg1 == 0xff9b && segs[2] == 0x0001)
        // Discard-Only Prefix 100::/64 (RFC 6666)
        || (seg0 == 0x0100 && segs[1..4] == [0, 0, 0])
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
        .no_proxy()
        .dns_resolver(Arc::new(SafeDnsResolver::public_only()))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .redirect(safe_redirect_policy(3))
        .user_agent(WEBDESK_USER_AGENT)
        .build()
        .expect("build general safe reqwest client")
}

/// Build the shared outbound HTTP client for `/directory/fetch-icon`.
pub fn build_icon_http_client(timeout_secs: u64) -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(SafeDnsResolver::public_only()))
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(safe_redirect_policy(3))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .expect("build icon safe reqwest client")
}

/// Build the shared outbound HTTP client for `/ai/chat` (no automatic redirects, 15s connect timeout, 60s read timeout).
pub fn build_ai_http_client(allow_loopback: bool) -> reqwest::Client {
    let resolver = if allow_loopback {
        SafeDnsResolver::allow_local(Vec::new())
    } else {
        SafeDnsResolver::public_only()
    };
    reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(resolver))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(WEBDESK_USER_AGENT)
        .build()
        .expect("build AI safe reqwest client")
}

/// Build the local/LAN outbound HTTP client for `/ai/chat` honoring `AI_ALLOWED_LOCAL_HOSTS`.
pub fn build_ai_local_http_client(allowed_hosts: Vec<String>) -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(SafeDnsResolver::allow_local(allowed_hosts)))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(WEBDESK_USER_AGENT)
        .build()
        .expect("build AI local safe reqwest client")
}

/// Build the outbound HTTP client for administrator-configured `DAILY_HOT_API_URL`,
/// permitting private/container networks while still blocking link-local & cloud metadata IPs.
pub fn build_daily_hot_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(SafeDnsResolver::allow_private_service()))
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(WEBDESK_USER_AGENT)
        .build()
        .expect("build daily hot service reqwest client")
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
            "64:ff9b::1",
            "64:ff9b::192.168.1.1",
            "64:ff9b::169.254.169.254",
            "64:ff9b:1::1",
            "64:ff9b:1:abcd::10.0.0.1",
            "100::1",
            "100::dead:beef",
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
        assert!(!is_disallowed_ip_with_policy(
            "127.0.0.1".parse().unwrap(),
            true
        ));
        assert!(!is_disallowed_ip_with_policy("::1".parse().unwrap(), true));
        assert!(is_disallowed_ip_with_policy(
            "169.254.169.254".parse().unwrap(),
            true
        ));
        assert!(is_disallowed_ip_with_policy(
            "192.168.1.1".parse().unwrap(),
            true
        ));
        assert!(is_disallowed_ip_with_policy(
            "64:ff9b::127.0.0.1".parse().unwrap(),
            true
        ));
        assert!(is_disallowed_ip_with_policy(
            "64:ff9b:1::1".parse().unwrap(),
            true
        ));
        assert!(is_disallowed_ip_with_policy(
            "100::1".parse().unwrap(),
            true
        ));
    }

    #[test]
    fn test_validate_http_url_restricts_non_standard_ports_unless_allow_loopback() {
        assert!(validate_public_http_url(&Url::parse("https://example.com/path").unwrap()).is_ok());
        assert!(validate_public_http_url(&Url::parse("http://93.184.216.34/").unwrap()).is_ok());
        assert!(
            validate_public_http_url(&Url::parse("https://93.184.216.34:443/").unwrap()).is_ok()
        );

        for non_std in [
            "http://93.184.216.34:6379/",
            "http://93.184.216.34:3306/",
            "http://93.184.216.34:22/",
            "https://example.com:8443/api",
        ] {
            let parsed = Url::parse(non_std).unwrap();
            assert!(
                validate_http_url_with_policy(&parsed, false).is_err(),
                "expected non-standard port {non_std} to be blocked when allow_loopback=false"
            );
        }

        // When allow_loopback=true (e.g. local Ollama / mock server), custom ports on loopback ONLY are allowed
        for local_custom in [
            "http://127.0.0.1:11434/v1",
            "http://localhost:11434/v1",
            "http://ollama.localhost:11434/v1",
            "http://[::1]:11434/v1",
        ] {
            let parsed = Url::parse(local_custom).unwrap();
            assert!(
                validate_http_url_with_policy(&parsed, true).is_ok(),
                "expected loopback custom port {local_custom} to be allowed when allow_loopback=true"
            );
        }

        // Public domains and public IPs on non-80/443 ports MUST STILL be blocked even when allow_loopback=true!
        for public_non_std in [
            "http://93.184.216.34:6379/",
            "http://93.184.216.34:3306/",
            "https://example.com:8443/v1",
            "http://localtest.me:6379/v1",
        ] {
            let parsed = Url::parse(public_non_std).unwrap();
            assert!(
                validate_http_url_with_policy(&parsed, true).is_err(),
                "expected public non-standard port {public_non_std} to be blocked even when allow_loopback=true"
            );
        }

        // Standard 80/443 on public hosts still pass when allow_loopback=true
        assert!(validate_http_url_with_policy(
            &Url::parse("https://api.openai.com/v1").unwrap(),
            true
        )
        .is_ok());

        // Admin-configured service URL allows self-hosted public & Docker/LAN private networks (e.g. :6688)
        // while STILL blocking link-local / cloud metadata addresses!
        assert!(validate_admin_configured_service_url(
            &Url::parse("https://hot.example.com:6688").unwrap(),
            true
        )
        .is_ok());
        assert!(validate_admin_configured_service_url(
            &Url::parse("http://192.168.1.10:6688").unwrap(),
            true
        )
        .is_ok());
        assert!(validate_admin_configured_service_url(
            &Url::parse("http://dailyhot:6688").unwrap(),
            true
        )
        .is_ok());
        assert!(validate_admin_configured_service_url(
            &Url::parse("http://172.18.0.5:6688").unwrap(),
            true
        )
        .is_ok());
        for metadata_url in [
            "http://169.254.169.254/latest/meta-data/",
            "http://169.254.169.254:6688/",
            "http://[fe80::1]:6688/",
            "http://metadata.google.internal/",
            "http://0.0.0.0:6688/",
        ] {
            assert!(
                validate_admin_configured_service_url(&Url::parse(metadata_url).unwrap(), true)
                    .is_err(),
                "expected admin service URL {metadata_url} to remain blocked"
            );
        }

        // Intranet IP on custom port still fails with intranet reason even when allow_loopback=true
        let lan_url = Url::parse("http://192.168.1.1:8080/").unwrap();
        assert!(validate_http_url_with_policy(&lan_url, true).is_err());
    }
}
