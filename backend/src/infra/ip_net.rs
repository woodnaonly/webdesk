use std::{
    fmt,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    str::FromStr,
};

/// Lightweight zero-dependency IPv4/IPv6 network prefix (supports bare IPs and CIDR notation).
/// Normalizes IPv6-mapped IPv4 addresses (`::ffff:a.b.c.d`) for consistent matching.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IpNet {
    V4 { network: u32, prefix_len: u8 },
    V6 { network: u128, prefix_len: u8 },
}

impl IpNet {
    pub fn new_v4(addr: Ipv4Addr, prefix_len: u8) -> Result<Self, String> {
        if prefix_len > 32 {
            return Err(format!(
                "IPv4 prefix length {prefix_len} out of range (0..=32)"
            ));
        }
        let mask = if prefix_len == 0 {
            0
        } else {
            u32::MAX << (32 - prefix_len)
        };
        Ok(Self::V4 {
            network: u32::from(addr) & mask,
            prefix_len,
        })
    }

    pub fn new_v6(addr: Ipv6Addr, prefix_len: u8) -> Result<Self, String> {
        if prefix_len > 128 {
            return Err(format!(
                "IPv6 prefix length {prefix_len} out of range (0..=128)"
            ));
        }
        if let Some(v4) = addr.to_ipv4_mapped() {
            if prefix_len >= 96 {
                return Self::new_v4(v4, prefix_len - 96);
            }
        }
        let mask = if prefix_len == 0 {
            0
        } else {
            u128::MAX << (128 - prefix_len)
        };
        Ok(Self::V6 {
            network: u128::from(addr) & mask,
            prefix_len,
        })
    }

    pub fn contains(&self, ip: IpAddr) -> bool {
        let normalized = match ip {
            IpAddr::V6(v6) => v6
                .to_ipv4_mapped()
                .map(IpAddr::V4)
                .unwrap_or(IpAddr::V6(v6)),
            IpAddr::V4(v4) => IpAddr::V4(v4),
        };

        match (*self, normalized) {
            (
                Self::V4 {
                    network,
                    prefix_len,
                },
                IpAddr::V4(v4),
            ) => {
                let mask = if prefix_len == 0 {
                    0
                } else {
                    u32::MAX << (32 - prefix_len)
                };
                (u32::from(v4) & mask) == network
            }
            (
                Self::V6 {
                    network,
                    prefix_len,
                },
                IpAddr::V6(v6),
            ) => {
                let mask = if prefix_len == 0 {
                    0
                } else {
                    u128::MAX << (128 - prefix_len)
                };
                (u128::from(v6) & mask) == network
            }
            (
                Self::V6 {
                    network,
                    prefix_len,
                },
                IpAddr::V4(_),
            ) => {
                if let IpAddr::V6(raw_v6) = ip {
                    let mask = if prefix_len == 0 {
                        0
                    } else {
                        u128::MAX << (128 - prefix_len)
                    };
                    (u128::from(raw_v6) & mask) == network
                } else {
                    false
                }
            }
            _ => false,
        }
    }
}

impl From<IpAddr> for IpNet {
    fn from(ip: IpAddr) -> Self {
        match ip {
            IpAddr::V4(v4) => Self::new_v4(v4, 32).expect("valid /32"),
            IpAddr::V6(v6) => Self::new_v6(v6, 128).expect("valid /128"),
        }
    }
}

impl From<Ipv4Addr> for IpNet {
    fn from(v4: Ipv4Addr) -> Self {
        Self::new_v4(v4, 32).expect("valid /32")
    }
}

impl From<Ipv6Addr> for IpNet {
    fn from(v6: Ipv6Addr) -> Self {
        Self::new_v6(v6, 128).expect("valid /128")
    }
}

impl FromStr for IpNet {
    type Err = String;

    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("empty IP/CIDR string".to_string());
        }

        if let Some((addr_part, prefix_part)) = trimmed.split_once('/') {
            let clean_addr = addr_part.trim().trim_matches(['[', ']']);
            let ip: IpAddr = clean_addr
                .parse()
                .map_err(|_| format!("invalid IP address in CIDR: {raw}"))?;
            let prefix_len: u8 = prefix_part
                .trim()
                .parse()
                .map_err(|_| format!("invalid CIDR prefix length: {raw}"))?;

            match ip {
                IpAddr::V4(v4) => Self::new_v4(v4, prefix_len),
                IpAddr::V6(v6) => Self::new_v6(v6, prefix_len),
            }
        } else {
            let clean_addr = trimmed.trim_matches(['[', ']']);
            let ip: IpAddr = clean_addr
                .parse()
                .map_err(|_| format!("invalid IP address: {raw}"))?;
            Ok(Self::from(ip))
        }
    }
}

impl fmt::Display for IpNet {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::V4 {
                network,
                prefix_len,
            } => write!(f, "{}/{}", Ipv4Addr::from(network), prefix_len),
            Self::V6 {
                network,
                prefix_len,
            } => write!(f, "{}/{}", Ipv6Addr::from(network), prefix_len),
        }
    }
}

pub fn default_trusted_proxies() -> Vec<IpNet> {
    vec![
        IpNet::from(Ipv4Addr::LOCALHOST),
        IpNet::from(Ipv6Addr::LOCALHOST),
    ]
}

pub fn parse_trusted_proxies(raw: Option<&str>) -> Vec<IpNet> {
    parse_trusted_proxies_strict(raw, false).unwrap_or_else(|_| default_trusted_proxies())
}

pub fn parse_trusted_proxies_strict(
    raw: Option<&str>,
    fail_fast: bool,
) -> Result<Vec<IpNet>, String> {
    let Some(raw_val) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(default_trusted_proxies());
    };

    let mut out = Vec::new();
    for token in raw_val.split(',') {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            continue;
        }
        match trimmed.parse::<IpNet>() {
            Ok(net) => {
                if !out.contains(&net) {
                    out.push(net);
                }
            }
            Err(_) => {
                if fail_fast {
                    return Err(format!(
                        "安全启动校验失败：TRUSTED_PROXIES 包含非法的 IP/CIDR 条目 \"{trimmed}\""
                    ));
                }
                tracing::warn!(value = %trimmed, "Invalid IP or CIDR in TRUSTED_PROXIES, ignoring entry");
            }
        }
    }
    Ok(out)
}
