use std::{net::SocketAddr, sync::Arc};

use axum::{
    extract::{ConnectInfo, FromRef, FromRequestParts},
    http::request::Parts,
};

use crate::{
    models::AppState,
    utils::{extract_client_ip, normalize_rate_limit_ip},
};

/// Unified Axum extractor that resolves the trusted client IP and its canonical rate-limit key
/// (with IPv6 `/64` collapsing) using `AppConfig::trust_proxy_headers` & `trusted_proxies`.
#[derive(Debug, Clone)]
pub struct ClientIp {
    pub raw: String,
    pub rate_key: String,
}

impl<S> FromRequestParts<S> for ClientIp
where
    S: Send + Sync,
    Arc<AppState>: FromRef<S>,
{
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let app_state = Arc::<AppState>::from_ref(state);
        let addr = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(sa)| *sa);
        let raw = extract_client_ip(&parts.headers, addr, &app_state.config);
        let rate_key = normalize_rate_limit_ip(&raw);
        Ok(Self { raw, rate_key })
    }
}
