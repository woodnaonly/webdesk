use axum::{
    extract::Request,
    http::{header::HeaderName, HeaderValue},
    middleware::Next,
    response::Response,
};
use uuid::Uuid;

pub const REQUEST_ID_HEADER_NAME: &str = "x-request-id";
pub const MAX_REQUEST_ID_LEN: usize = 64;

pub static REQUEST_ID_HEADER: HeaderName = HeaderName::from_static(REQUEST_ID_HEADER_NAME);

/// Validate whether an incoming `x-request-id` header value is safe to reuse:
/// non-empty, `<= 64` bytes, and strictly visible ASCII graphic characters (`0x21..=0x7E`, no control chars or spaces).
pub fn sanitize_incoming_request_id(raw: Option<&HeaderValue>) -> Option<String> {
    let val = raw?.to_str().ok()?;
    let trimmed = val.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_REQUEST_ID_LEN {
        return None;
    }
    if !trimmed.bytes().all(|b| b.is_ascii_graphic()) {
        return None;
    }
    Some(trimmed.to_string())
}

/// Middleware that reuses a valid incoming ASCII `x-request-id` (`<= 64` chars) or generates a UUIDv4,
/// injecting `x-request-id` into both the request headers (for `TraceLayer` span extraction & handlers)
/// and the outgoing response headers.
pub async fn request_id_middleware(mut req: Request, next: Next) -> Response {
    let req_id = sanitize_incoming_request_id(req.headers().get(&REQUEST_ID_HEADER))
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    let header_val = HeaderValue::from_str(&req_id)
        .unwrap_or_else(|_| HeaderValue::from_static("invalid-request-id"));

    req.headers_mut()
        .insert(REQUEST_ID_HEADER.clone(), header_val.clone());

    let mut res = next.run(req).await;
    res.headers_mut()
        .insert(REQUEST_ID_HEADER.clone(), header_val);
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_incoming_request_ids() {
        let valid = HeaderValue::from_static("req-2026_abc.123:xyz");
        assert_eq!(
            sanitize_incoming_request_id(Some(&valid)).as_deref(),
            Some("req-2026_abc.123:xyz")
        );

        let max_len_str = "a".repeat(64);
        let max_len_val = HeaderValue::from_str(&max_len_str).unwrap();
        assert_eq!(
            sanitize_incoming_request_id(Some(&max_len_val)).as_deref(),
            Some(max_len_str.as_str())
        );

        let too_long_str = "a".repeat(65);
        let too_long_val = HeaderValue::from_str(&too_long_str).unwrap();
        assert!(sanitize_incoming_request_id(Some(&too_long_val)).is_none());

        let blank = HeaderValue::from_static("   ");
        assert!(sanitize_incoming_request_id(Some(&blank)).is_none());

        let with_space = HeaderValue::from_static("bad id with space");
        assert!(sanitize_incoming_request_id(Some(&with_space)).is_none());

        assert!(sanitize_incoming_request_id(None).is_none());
    }
}
